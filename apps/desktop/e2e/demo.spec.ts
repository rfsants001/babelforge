import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron, expect, test } from '@playwright/test';

/**
 * Grava o vídeo de demo do README (o mesmo fluxo do smoke, com pausas para leitura).
 * Só roda com BF_DEMO_DIR definido: `BF_DEMO_DIR=/tmp/demo pnpm e2e demo` e depois `scripts/demo-gif.sh /tmp/demo`.
 */
const outDir = process.env['BF_DEMO_DIR'];
const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');
const fixtureGame = join(appDir, '..', '..', 'fixtures', 'fixture-game-json', 'game');
const SIZE = { width: 1280, height: 800 };
// O teste do patch numa cópia roda o bf-patcher nativo (mesma resolução do smoke).
const target = join(appDir, '..', '..', 'sidecars', 'target');
const patcherBin = ['release', 'debug'].map((p) => join(target, p, 'bf-patcher')).find((p) => existsSync(p));
const patcherExe = [join(target, 'x86_64-pc-windows-msvc', 'release', 'bf-patcher.exe')].find((p) => existsSync(p));

test.skip(!outDir, 'demo: defina BF_DEMO_DIR para gravar');

test('demo do README', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'bf-demo-'));
  const gameDir = join(scratch, 'Fixture Quest');
  await cp(fixtureGame, gameDir, { recursive: true });
  const stub = join(scratch, 'bf-patcher-stub.exe');
  // Stub PE mínimo (MZ + e_lfanew + "PE\0\0"): o gerador do instalador confere o cabeçalho PE.
    const pe = Buffer.alloc(0x200);
    pe.write('MZ', 0, 'latin1');
    pe.writeUInt32LE(0x80, 0x3c);
    pe.write('PE\0\0', 0x80, 'latin1');
    await writeFile(stub, pe);

  const app = await electron.launch({
    args: [...(process.platform === 'linux' ? ['--no-sandbox'] : []), `--user-data-dir=${join(scratch, 'user-data')}`, appDir],
    env: { BF_PATCHER_EXE: patcherExe ?? stub, ...(patcherBin ? { BF_PATCHER_BIN: patcherBin } : {}), ...process.env, BF_MOCK_PROVIDER: '1', BF_MOCK_CORE: '' },
  });
  try {
    await app.evaluate(({ dialog, BrowserWindow }, [answers, size]) => {
      const queue = [...answers];
      dialog.showOpenDialog = (() => {
        const next = queue.shift();
        return Promise.resolve(next === undefined ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [next] });
      }) as typeof dialog.showOpenDialog;
      BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height);
    }, [[gameDir, join(scratch, 'out')], SIZE] as const);

    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'Pular introdução', exact: true }).click();
    await page.waitForLoadState('domcontentloaded');
    const beat = (ms = 1600) => page.waitForTimeout(ms);

    // O recordVideo do Playwright não sobe com Electron no WSL: quadros com timestamp viram o vídeo depois.
    const frames = join(outDir!, 'frames');
    await mkdir(frames, { recursive: true });
    const concat: string[] = ['ffconcat version 1.0'];
    let recording = true;
    const recorder = (async () => {
      let last = Date.now();
      for (let i = 0; recording; i++) {
        const name = `${String(i).padStart(5, '0')}.png`;
        await page.screenshot({ path: join(frames, name) }).catch(() => undefined);
        const now = Date.now();
        if (i > 0) concat.push(`duration ${((now - last) / 1000).toFixed(3)}`);
        concat.push(`file frames/${name}`);
        last = now;
        await page.waitForTimeout(60).catch(() => undefined);
      }
      concat.push('duration 0.1');
    })();
    await beat(2500);

    await page.getByRole('button', { name: 'Adicionar pasta' }).click();
    await beat(900);
    await page.getByRole('button', { name: 'Adicionar', exact: true }).click();
    await beat();
    await page.getByRole('button', { name: 'Ver relatório' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Relatório de compatibilidade' })).toBeVisible();
    await beat(2800);
    await page.getByRole('button', { name: 'Criar projeto' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Projeto e progresso' })).toBeVisible();
    await beat(2200);
    await page.getByRole('button', { name: 'Traduzir' }).click();
    await expect(page.getByText('Concluído', { exact: true })).toBeVisible();
    await beat(1800);

    await page.getByRole('link', { name: 'Editor', exact: true }).click();
    await expect(page.getByRole('table', { name: 'Editor' })).toContainText('[pt-BR]');
    await beat(3000);

    await page.getByRole('link', { name: 'Exportar instalador', exact: true }).click();
    await beat(1500);
    await page.getByRole('button', { name: 'Gerar instalador' }).click();
    await expect(page.getByTestId('installer-path')).toContainText('.exe');
    await beat(3200);
    recording = false;
    await recorder;
    await writeFile(join(outDir!, 'frames.ffconcat'), concat.join('\n') + '\n');
  } finally {
    await app.close().catch(() => undefined);
    await rm(scratch, { recursive: true, force: true });
  }
});
