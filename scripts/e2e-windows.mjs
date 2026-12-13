#!/usr/bin/env node
// E2E do instalador .exe no Windows real (T-033). Roda em Windows nativo (CI windows-latest) ou no
// WSL2 com interop (.exe a partir de /mnt/c). Veja scripts/e2e-windows.README.md.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IS_WIN = process.platform === 'win32';
const FIXTURE = join(ROOT, 'fixtures', 'fixture-game-json');
const SIDECARS = join(ROOT, 'sidecars');
const PATCHER_EXE = process.env.BF_PATCHER_EXE ?? join(SIDECARS, 'target', 'x86_64-pc-windows-msvc', 'release', 'bf-patcher.exe');
const PATCHER_BIN = process.env.BF_PATCHER_BIN ?? (IS_WIN ? PATCHER_EXE : join(SIDECARS, 'target', 'release', 'bf-patcher'));

const results = [];
const log = (m) => process.stdout.write(`${m}\n`);

// ---------- helpers de plataforma ----------
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 180_000, ...opts });
  if (r.error) throw new Error(`${cmd}: ${r.error.message}`);
  return r;
}
const first = (s) => s.replace(/\r/g, '').split('\n')[0].trim();

/** Caminho (do lado de quem roda o script) -> caminho Windows. */
function toWin(p) {
  return IS_WIN ? p : first(run('wslpath', ['-w', p]).stdout);
}
function fromWin(p) {
  return IS_WIN ? p : first(run('wslpath', ['-u', p]).stdout);
}
function winTemp() {
  if (IS_WIN) return tmpdir();
  return fromWin(first(run('cmd.exe', ['/c', 'echo %TEMP%'], { cwd: '/mnt/c' }).stdout));
}
/** Executa um programa Windows. cwd precisa ser uma pasta do Windows (evita aviso de UNC). */
function winRun(exe, args, cwd) {
  const r = run(exe, args, { cwd });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
function psRun(script, cwd) {
  return winRun(IS_WIN ? 'powershell.exe' : 'powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], cwd);
}
const regTestPath = (key) => `HKCU:\\${key}`;

function findTool(envVar, names, winDefaults) {
  if (process.env[envVar]) return process.env[envVar];
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const n of names) if (existsSync(join(dir, n))) return join(dir, n);
  }
  for (const c of IS_WIN ? winDefaults : []) if (existsSync(c)) return c;
  throw new Error(`ferramenta não encontrada (${names.join('/')}); defina ${envVar}`);
}

// ---------- snapshot da árvore ----------
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
/** Mapa relpath -> hash (arquivos) ou "<dir>" (pastas). */
function snapshot(dir) {
  const out = new Map();
  const walk = (d, rel) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const r = rel ? `${rel}/${name}` : name;
      if (statSync(p).isDirectory()) {
        out.set(r, '<dir>');
        walk(p, r);
      } else out.set(r, sha256(p));
    }
  };
  walk(dir, '');
  return out;
}
function diffSnapshots(a, b) {
  const d = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    if (a.get(k) !== b.get(k)) d.push(`${k}: ${a.get(k) ?? '(ausente)'} -> ${b.get(k) ?? '(ausente)'}`);
  }
  return d;
}

// ---------- build do instalador ----------
async function buildInstaller(work) {
  const cli = join(ROOT, 'apps', 'cli', 'dist', 'main.js');
  if (!existsSync(cli)) throw new Error('apps/cli/dist ausente: rode `pnpm -r build` antes');
  if (!existsSync(PATCHER_EXE)) {
    log('compilando bf-patcher.exe...');
    const args = IS_WIN
      ? ['build', '--release', '-p', 'bf-patcher', '--target', 'x86_64-pc-windows-msvc']
      : ['xwin', 'build', '--release', '-p', 'bf-patcher', '--target', 'x86_64-pc-windows-msvc'];
    const r = spawnSync('cargo', args, { cwd: SIDECARS, stdio: 'inherit' });
    if (r.status !== 0) throw new Error('falha ao compilar bf-patcher.exe');
  }
  if (!IS_WIN && !existsSync(PATCHER_BIN)) {
    const r = spawnSync('cargo', ['build', '--release', '-p', 'bf-patcher'], { cwd: SIDECARS, stdio: 'inherit' });
    if (r.status !== 0) throw new Error('falha ao compilar bf-patcher (linux)');
  }
  const genpat = findTool('BF_GENPAT', ['genpat', 'GenPat', 'GenPat.exe'], ['C:\\Program Files (x86)\\NSIS\\Bin\\GenPat.exe', 'C:\\Program Files\\NSIS\\Bin\\GenPat.exe']);
  const makensis = findTool('BF_MAKENSIS', ['makensis', 'makensis.exe'], ['C:\\Program Files (x86)\\NSIS\\makensis.exe', 'C:\\Program Files\\NSIS\\makensis.exe']);
  const r = spawnSync(
    process.execPath,
    [cli, 'pipeline', '-p', FIXTURE, '--to', 'installer', '--provider', 'mock', '--work', work, '--json',
      '--genpat', genpat, '--makensis', makensis, '--patcher-exe', PATCHER_EXE, '--patcher-bin', PATCHER_BIN],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  const last = (r.stdout ?? '').trim().split('\n').pop() ?? '';
  let res;
  try { res = JSON.parse(last); } catch { throw new Error(`bf pipeline sem resultado JSON: ${r.stdout}\n${r.stderr}`); }
  if (!res.ok) throw new Error(`bf pipeline falhou: ${last}`);
  return { exe: res.data.artifacts.installerFile, patch: res.data.artifacts.patchFile };
}

// ---------- cenários ----------
const INST = {};
function newCase(root, name) {
  const dir = join(root, name);
  const game = join(dir, 'game');
  mkdirSync(dir, { recursive: true });
  cpSync(join(FIXTURE, 'game'), game, { recursive: true });
  const setup = join(dir, 'setup.exe');
  cpSync(INST.exe, setup);
  return { dir, game, setup, gameWin: toWin(game) };
}
const installerRun = (c, extra = []) => winRun(c.setup, ['/S', ...extra, `/D=${c.gameWin}`], c.dir).code;

/** Roda o uninstaller registrado (QuietUninstallString) e espera a chave sumir. */
function uninstallRegistered(c) {
  const q = psRun(`(Get-ItemProperty '${regTestPath(INST.regKey)}').QuietUninstallString`, c.dir);
  const cmd = first(q.out);
  const m = /^"([^"]+)"\s*(.*)$/.exec(cmd);
  if (!m) throw new Error(`QuietUninstallString inesperada: "${cmd}"`);
  const stateDir = m[1].replace(/[\\/][^\\/]+$/, '');
  // O uninstaller NSIS se copia para %TEMP% e relança: retorna logo, então esperamos o efeito.
  // Via PowerShell: em WSL a pasta de estado em %LOCALAPPDATA% não é visível pelo /mnt/c.
  psRun(`& '${m[1]}' ${m[2]}`, c.dir);
  const t0 = Date.now();
  while (Date.now() - t0 < 60_000) {
    const keyGone = !regExists(c);
    const stateGone = psRun(`if (Test-Path -LiteralPath '${stateDir}') { exit 1 } else { exit 0 }`, c.dir).code === 0;
    if (keyGone && stateGone) return true;
    spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},500)']);
  }
  return false;
}
function forceCleanRegistration(c) {
  psRun(`Remove-Item -Recurse -Force -ErrorAction SilentlyContinue '${regTestPath(INST.regKey)}'; Remove-Item -Recurse -Force -ErrorAction SilentlyContinue (Join-Path $env:LOCALAPPDATA 'Babelforge\\${INST.patchId}')`, c.dir);
}
const regExists = (c) => psRun(`if (Test-Path '${regTestPath(INST.regKey)}') { exit 0 } else { exit 1 }`, c.dir).code === 0;

function check(cond, msg, fails) { if (!cond) fails.push(msg); }

const SCENARIOS = [
  {
    id: 'a',
    name: 'instalar (/S /D=)',
    async run(c, f) {
      const base = snapshot(c.game);
      const code = installerRun(c);
      check(code === 0, `exit ${code} (esperado 0)`, f);
      for (const op of INST.manifest.operations) {
        const h = sha256(join(c.game, ...op.path.split('/')));
        check(h === op.targetHash, `${op.path}: hash ${h} != targetHash ${op.targetHash}`, f);
      }
      const id = INST.patchId;
      check(existsSync(join(c.game, '.babelforge', 'receipts', id, 'install-receipt.json')), 'recibo ausente', f);
      check(existsSync(join(c.game, '.babelforge', 'backup', id)), 'backup ausente', f);
      check(regExists(c), 'chave HKCU ausente após instalar', f);
      check(diffSnapshots(base, snapshot(c.game)).length > 0, 'nada mudou na árvore', f);
      return `exit 0, ${INST.manifest.operations.length} alvos com targetHash, recibo+backup+HKCU ok`;
    },
  },
  {
    id: 'b',
    name: 'versão errada -> exit 10, nada tocado',
    async run(c, f) {
      const victim = join(c.game, 'data', 'text', 'items.json');
      writeFileSync(victim, `${readFileSync(victim, 'utf8')}\n`);
      const base = snapshot(c.game);
      const code = installerRun(c);
      check(code === 10, `exit ${code} (esperado 10)`, f);
      const d = diffSnapshots(base, snapshot(c.game));
      check(d.length === 0, `árvore alterada: ${d.join('; ')}`, f);
      check(!regExists(c), 'chave HKCU criada indevidamente', f);
      return `exit ${code}, árvore idêntica (${base.size} entradas)`;
    },
  },
  {
    id: 'c',
    name: 'falha no meio -> rollback byte a byte',
    async run(c, f) {
      // Falha real, sem fault injection: o ÚLTIMO alvo fica aberto com FileShare.Read (leitura ok,
      // mas rename/delete/escrita negados). O patcher passa por verificação de hash e backup,
      // aplica os 2 primeiros alvos e quebra no rename do último -> rollback pelo journal.
      const ops = INST.manifest.operations;
      const lastOp = ops[ops.length - 1];
      const locked = toWin(join(c.game, ...lastOp.path.split('/')));
      const base = snapshot(c.game);
      const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `$f=[IO.File]::Open('${locked}','Open','Read','Read'); Write-Output 'LOCKED'; Start-Sleep -Seconds 120; $f.Close()`],
      { cwd: c.dir, stdio: ['ignore', 'pipe', 'ignore'] });
      try {
        await new Promise((res, rej) => {
          const t = setTimeout(() => rej(new Error('powershell não travou o arquivo')), 30_000);
          holder.stdout.on('data', (d) => { if (String(d).includes('LOCKED')) { clearTimeout(t); res(); } });
          holder.on('error', rej);
        });
        const code = installerRun(c);
        check(code === 20, `exit ${code} (esperado 20: falha com rollback ok)`, f);
      } finally {
        if (IS_WIN) spawnSync('taskkill', ['/pid', String(holder.pid), '/T', '/F']); else holder.kill();
        await new Promise((r) => setTimeout(r, 1000));
      }
      // O diretório .babelforge pode permanecer com backup/journal; o jogo em si tem de voltar ao baseline.
      const now = snapshot(c.game);
      for (const k of [...now.keys()]) if (k === '.babelforge' || k.startsWith('.babelforge/')) now.delete(k);
      const d = diffSnapshots(base, now);
      check(d.length === 0, `árvore difere do baseline: ${d.join('; ')}`, f);
      check(!existsSync(join(c.game, '.babelforge', 'receipts', INST.patchId)), 'recibo existe após falha', f);
      check(!regExists(c), 'chave HKCU criada após falha', f);
      const leftovers = existsSync(join(c.game, '.babelforge')) ? [...snapshot(c.game).keys()].filter((k) => k.startsWith('.babelforge')).length : 0;
      return `exit 20, jogo igual ao baseline (lock FileShare.Read em ${lastOp.path}); .babelforge residual: ${leftovers} entradas`;
    },
  },
  {
    id: 'd',
    name: 'desinstalar (registrado, /S)',
    async run(c, f) {
      const base = snapshot(c.game);
      check(installerRun(c) === 0, 'instalação prévia falhou', f);
      check(regExists(c), 'chave HKCU ausente após instalar', f);
      const done = uninstallRegistered(c);
      check(done, 'uninstaller não concluiu em 60 s (chave/pasta de estado ainda existem)', f);
      const d = diffSnapshots(base, snapshot(c.game));
      check(d.length === 0, `árvore difere do baseline: ${d.join('; ')}`, f);
      check(!regExists(c), 'chave HKCU ainda existe', f);
      return 'árvore == baseline (incl. recibo removido), chave HKCU e pasta de estado removidas';
    },
  },
  {
    id: 'e',
    name: 'instalar duas vezes',
    async run(c, f) {
      check(installerRun(c) === 0, 'primeira instalação falhou', f);
      const after1 = snapshot(c.game);
      const code = installerRun(c);
      check(code === 0, `segunda: exit ${code} (esperado 0)`, f);
      const d = diffSnapshots(after1, snapshot(c.game));
      check(d.length === 0, `segunda execução alterou a árvore: ${d.join('; ')}`, f);
      for (const op of INST.manifest.operations) {
        check(sha256(join(c.game, ...op.path.split('/'))) === op.targetHash, `${op.path} não está mais no targetHash`, f);
      }
      const base = snapshot(join(FIXTURE, 'game'));
      check(uninstallRegistered(c), 'uninstall após 2x não concluiu', f);
      const d2 = diffSnapshots(base, snapshot(c.game));
      check(d2.length === 0, `uninstall após 2x: árvore difere do baseline: ${d2.join('; ')}`, f);
      return 'segunda: exit 0, árvore intacta; uninstall depois restaura o baseline';
    },
  },
  {
    id: 'upgrade',
    name: 'atualizar um patch existente e restaurar os originais na desinstalação',
    async run(c, f) {
      const base = snapshot(c.game);
      const previous = join(c.dir, 'previous');
      mkdirSync(previous);
      cpSync(INST.payload, previous, { recursive: true });
      const manifest = join(previous, 'manifest.json');
      const operations = INST.manifest.operations.slice(0, -1);
      writeFileSync(manifest, JSON.stringify({ ...INST.manifest, version: '0.9.0', operations }));
      const args = ['--game', c.gameWin];
      const old = winRun(PATCHER_EXE, ['apply', '--manifest', toWin(manifest), '--payload', toWin(previous), ...args], c.dir);
      if (old.code !== 0) throw new Error(old.out);
      const checkUpgrade = winRun(PATCHER_EXE, ['check', '--manifest', toWin(join(INST.payload, 'manifest.json')), '--update', ...args], c.dir);
      check(checkUpgrade.code === 0, 'a verificação do assistente rejeitou um upgrade válido', f);
      check(installerRun(c) === 0, 'o upgrade do instalador falhou', f);
      for (const op of INST.manifest.operations) {
        check(sha256(join(c.game, ...op.path.split('/'))) === op.targetHash, op.path + ': hash após upgrade divergiu', f);
      }
      check(regExists(c), 'o desinstalador do upgrade não foi registrado', f);
      check(uninstallRegistered(c), 'o desinstalador do upgrade não concluiu', f);
      check(diffSnapshots(base, snapshot(c.game)).length === 0, 'a desinstalação não restaurou o baseline após upgrade', f);
      return 'upgrade sem remoção manual, hashes verificados e desinstalação restaurou o baseline';
    },
  },
  {
    id: 'library-restore',
    name: 'restaurar pela biblioteca com verificação de arquivos e backup',
    async run(c, f) {
      const base = snapshot(c.game);
      const args = ['--game', c.gameWin];
      const first = winRun(PATCHER_EXE, ['apply', '--manifest', toWin(join(INST.payload, 'manifest.json')),
        '--payload', toWin(INST.payload), ...args], c.dir);
      if (first.code !== 0) throw new Error(first.out);
      const status = () => winRun(PATCHER_EXE, ['status', '--verify', ...args], c.dir);
      const restore = () => winRun(PATCHER_EXE, ['uninstall', '--strict', '--patch-id', INST.patchId, ...args], c.dir);
      check(status().out.includes('"integrity":"verified"'), 'o estado deveria estar verificado', f);
      const file = join(c.game, ...INST.manifest.operations[0].path.split('/'));
      const translation = readFileSync(file);
      writeFileSync(file, 'externally changed test file');
      const affected = snapshot(c.game);
      const refused = restore();
      check(refused.code === 20 && refused.out.includes('"code":"UPDATE_CONFLICT"'), 'a restauração deveria recusar a mudança', f);
      check(status().out.includes('"integrity":"changed"'), 'o estado deveria indicar a mudança', f);
      check(diffSnapshots(affected, snapshot(c.game)).length === 0, 'a recusa alterou arquivos ou backups', f);
      writeFileSync(file, translation);
      const restored = restore();
      check(restored.code === 0, restored.out, f);
      check(diffSnapshots(base, snapshot(c.game)).length === 0, 'a restauração pela biblioteca divergiu do original', f);
      return 'verificação detectou alteração externa, preservou os backups e restaurou byte a byte';
    },
  },
  {
    id: 'f',
    name: 'pasta não gravável (sem elevação) -> exit 40',
    async run(c, f) {
      const user = first(winRun('cmd.exe', ['/c', 'echo %USERNAME%'], c.dir).out);
      const ic = winRun('icacls.exe', [c.gameWin, '/deny', `${user}:(OI)(CI)(WD,AD)`], c.dir);
      check(ic.code === 0, `icacls falhou: ${ic.out}`, f);
      try {
        const base = snapshot(c.game);
        // /NOELEVATE: sem ele o instalador pediria UAC (não automatizável).
        const code = installerRun(c, ['/NOELEVATE']);
        check(code === 40, `exit ${code} (esperado 40)`, f);
        const d = diffSnapshots(base, snapshot(c.game));
        check(d.length === 0, `árvore alterada: ${d.join('; ')}`, f);
        check(!regExists(c), 'chave HKCU criada', f);
        return `exit ${code}; ACL deny (WD,AD) para ${user}; árvore intacta`;
      } finally {
        winRun('icacls.exe', [c.gameWin, '/remove:d', user], c.dir);
      }
    },
  },
];

// ---------- main ----------
async function main() {
  const base = mkdtempSync(join(winTemp(), 'bf-e2e-'));
  log(`pasta temporária: ${toWin(base)} (${IS_WIN ? 'Windows nativo' : 'WSL2 interop'})`);
  try {
    const built = await buildInstaller(join(base, 'work'));
    INST.exe = built.exe;
    const { extractPatchPackage, readPatchPackage } = await import(pathToFileURL(join(ROOT, 'packages', 'patch-builder', 'dist', 'index.js')).href);
    const pkg = await readPatchPackage(built.patch);
    INST.manifest = pkg.manifest;
    INST.payload = join(base, 'current-package');
    await extractPatchPackage(pkg, INST.payload);
    INST.patchId = INST.manifest.patchId;
    INST.regKey = `Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Babelforge-${INST.patchId}`;
    log(`instalador: ${sha256(INST.exe)}  ${statSync(INST.exe).size} bytes  patchId ${INST.patchId}`);
    for (const op of INST.manifest.operations) log(`  ${op.path}  source ${op.sourceHash.slice(0, 12)}  target ${op.targetHash}`);

    for (const s of SCENARIOS) {
      const c = newCase(base, `case-${s.id}`);
      const fails = [];
      let detail = '';
      try {
        detail = await s.run(c, fails);
      } catch (e) {
        fails.push(`exceção: ${e.stack ?? e.message}`);
      } finally {
        if (regExists(c)) forceCleanRegistration(c);
        rmSync(c.dir, { recursive: true, force: true });
      }
      const ok = fails.length === 0;
      results.push({ id: s.id, name: s.name, ok, detail: ok ? detail : fails.join(' | ') });
      log(`${ok ? 'PASS' : 'FAIL'}  (${s.id}) ${s.name}: ${ok ? detail : fails.join(' | ')}`);
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
  const failed = results.filter((r) => !r.ok);
  log(`\n${results.length - failed.length}/${results.length} cenários ok`);
  process.exitCode = failed.length === 0 ? 0 : 1;
}

main().catch((e) => {
  log(`erro fatal: ${e.stack ?? e.message}`);
  process.exitCode = 2;
});
