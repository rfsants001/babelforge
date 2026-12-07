import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveTools } from '@babelforge/runtime';

const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, '../dist/main.js');
const FIXTURE = join(here, '../../../fixtures/fixture-game-json');
const SIDECARS = join(here, '../../../sidecars');

let root: string;
let env: NodeJS.ProcessEnv;

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
  lines: Record<string, unknown>[];
  result: { ok: boolean; command: string; exitCode: number; data?: any; error?: { code: string; message: string } };
}

/** Runs the real `bf` binary (node dist/main.js). */
function bf(...args: string[]): Run {
  const r = spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8', cwd: root, timeout: 120_000 });
  const lines = args.includes('--json')
    ? r.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)
    : [];
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, lines, result: lines.at(-1) as Run['result'] };
}

beforeAll(async () => {
  if (!existsSync(CLI)) execFileSync('pnpm', ['exec', 'tsc', '-b'], { cwd: join(here, '..'), stdio: 'ignore' });
  root = await mkdtemp(join(tmpdir(), 'bf-cli-'));
  const tools = resolveTools();
  let exe = tools.patcherExe;
  if (!existsSync(exe)) {
    // Minimal PE stub: enough for the installer packer when the cross-compiled bf-patcher.exe is not available.
    const stub = Buffer.alloc(0x200);
    stub.write('MZ', 0, 'latin1');
    stub.writeUInt32LE(0x80, 0x3c);
    stub.write('PE\0\0', 0x80, 'latin1');
    exe = join(root, 'bf-patcher.exe');
    await writeFile(exe, stub);
  }
  let bin = tools.patcherBin;
  if (!bin || !existsSync(bin)) {
    execFileSync('cargo', ['build', '-p', 'bf-patcher'], { cwd: SIDECARS, stdio: 'ignore' });
    bin = join(SIDECARS, 'target/debug/bf-patcher');
  }
  env = { ...process.env, BF_PATCHER_EXE: exe, BF_PATCHER_BIN: bin };
}, 900_000);
afterAll(() => rm(root, { recursive: true, force: true }));

describe('bf pipeline (binary)', () => {
  const work = (): string => join(root, 'work');

  it('fixture -> installer .exe with the mock provider, NDJSON events and a final result', async () => {
    const r = bf('pipeline', '-p', FIXTURE, '--to', 'installer', '--provider', 'mock', '--work', work(), '--json');
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.result).toMatchObject({ type: 'result', ok: true, command: 'pipeline', exitCode: 0 });
    const stages = r.lines.filter((l) => l['type'] === 'stage.start').map((l) => l['stage']);
    expect(stages).toEqual(['inspect', 'project', 'extract', 'translate', 'validate', 'apply', 'build', 'patch', 'verify', 'installer']);
    expect(r.lines[0]).toMatchObject({ type: 'job.started' });
    expect(r.lines.at(-2)).toMatchObject({ type: 'job.finished', ok: true });
    const exe = r.result.data.artifacts.installerFile as string;
    expect((await readFile(exe)).toString('latin1', 0, 2)).toBe('MZ');
    expect(r.result.data.artifacts.patchFile).toMatch(/\.bfpatch$/);
  }, 180_000);

  it('jobs shows the completed job from SQLite (list and by id)', () => {
    const list = bf('jobs', '-p', FIXTURE, '--work', work(), '--json');
    expect(list.code).toBe(0);
    const [job] = list.result.data.jobs;
    expect(job).toMatchObject({ status: 'completed', stage: 'installer' });
    const one = bf('jobs', '-p', FIXTURE, job.id, '--work', work(), '--json');
    expect(one.result.data.job.id).toBe(job.id);
    expect(bf('jobs', '-p', FIXTURE, 'nope', '--work', work(), '--json').code).toBe(10);
  });

  it('single-stage commands work on the existing project', () => {
    for (const cmd of ['extract', 'translate', 'validate', 'build', 'patch']) {
      const r = bf(cmd, '-p', work(), '--json');
      expect(r.code, `${cmd}: ${r.stdout.slice(-300)}`).toBe(0);
      expect(r.result.data.stages).toEqual(cmd === 'build' ? ['apply', 'build'] : [cmd]);
    }
    const installer = bf('installer', '-p', work(), '--out', join(root, 'custom.exe'), '--json');
    expect(installer.code).toBe(0);
    expect(existsSync(join(root, 'custom.exe'))).toBe(true);
    // Nothing unfinished: --resume has nothing to continue.
    expect(bf('translate', '-p', work(), '--resume', '--json').code).toBe(10);
  }, 180_000);

  it('scan and inspect', () => {
    const scan = bf('scan', '--path', join(FIXTURE, 'game'), '--json');
    expect(scan.code).toBe(0);
    expect(scan.result.data.games).toHaveLength(1);
    const inspect = bf('inspect', FIXTURE, '--json');
    expect(inspect.code).toBe(0);
    expect(inspect.result.data).toMatchObject({ adapterId: 'fixture-json', report: { level: 'L2' } });
  });
});

describe('bf exit codes', () => {
  it.each([
    [['bogus'], 2],
    [['pipeline'], 2],
    [['pipeline', '-p', '/x', '--nope'], 2],
    [['pipeline', '-p', '/x', '--to', 'moon'], 2],
    [['scan', '--store', 'steam'], 2],
    [['pipeline', '-p', '/does/not/exist'], 10],
    [['pipeline', '-p', FIXTURE, '--provider', 'nope', '--to', 'translate'], 30],
  ])('bf %j exits %i', (args, code) => {
    const r = bf(...(args as string[]), '--work', join(root, `ec-${code}-${args.length}`), '--json');
    expect(r.code).toBe(code);
    expect(r.result).toMatchObject({ ok: false, exitCode: code });
  });

  it('unknown engine exits 11 and prints help on --help', async () => {
    const empty = await mkdtemp(join(root, 'empty-'));
    expect(bf('pipeline', '-p', empty, '--work', join(root, 'w-empty'), '--json').code).toBe(11);
    const help = bf('--help');
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('Exit codes');
  });
});
