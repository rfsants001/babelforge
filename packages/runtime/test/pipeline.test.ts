import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PipelineEvent, TranslationProvider } from '@babelforge/contracts';
import { STAGES } from '@babelforge/core';
import { createMockProvider, type MockProviderOptions } from '@babelforge/provider-mock';
import { createRuntime, resolveTools } from '../src/index.js';
import { loadSegmentsForTest } from './segments.js';

const here = dirname(fileURLToPath(import.meta.url));
const GAME = join(here, '../../../fixtures/fixture-game-json/game');
const SIDECARS = join(here, '../../../sidecars');

let root: string;
let patcherExe: string;
let patcherBin: string;

/** Minimal PE stub when the cross-compiled bf-patcher.exe is not around (same trick as installer-builder tests). */
async function peStub(dir: string): Promise<string> {
  const stub = Buffer.alloc(0x200);
  stub.write('MZ', 0, 'latin1');
  stub.writeUInt32LE(0x80, 0x3c);
  stub.write('PE\0\0', 0x80, 'latin1');
  const path = join(dir, 'bf-patcher.exe');
  await writeFile(path, stub);
  return path;
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'bf-runtime-'));
  const tools = resolveTools();
  patcherExe = existsSync(tools.patcherExe) ? tools.patcherExe : await peStub(root);
  if (tools.patcherBin && existsSync(tools.patcherBin)) patcherBin = tools.patcherBin;
  else {
    execFileSync('cargo', ['build', '-p', 'bf-patcher'], { cwd: SIDECARS, stdio: 'ignore' });
    patcherBin = join(SIDECARS, 'target/debug/bf-patcher');
  }
}, 900_000);
afterAll(() => rm(root, { recursive: true, force: true }));

/** Provider wrapper that counts `translate` calls. */
function counting(options: MockProviderOptions = {}): { provider: TranslationProvider; calls: () => number } {
  const inner = createMockProvider(options);
  let n = 0;
  const provider: TranslationProvider = {
    ...inner,
    translate: (req, signal) => {
      n++;
      return inner.translate(req, signal);
    },
  };
  return { provider, calls: () => n };
}

function setup(name: string, provider: TranslationProvider) {
  const dir = join(root, name);
  const runtime = createRuntime({
    dbPath: join(dir, '.babelforge', 'jobs.db'),
    logLevel: 'error',
    tools: { patcherExe, patcherBin },
    providerFactory: (id) => (id === 'mock' ? provider : undefined),
  });
  return { dir, runtime, pipeline: runtime.pipeline };
}

const types = (events: PipelineEvent[]): string[] => events.map((e) => (e.type.startsWith('stage.') ? `${e.type}:${(e as { stage: string }).stage}` : e.type));

describe('pipeline: fixture -> installer .exe (mock provider)', () => {
  it('runs every stage, emits events and leaves a completed job in SQLite', async () => {
    const { dir, runtime, pipeline } = setup('full', counting().provider);
    const events: PipelineEvent[] = [];
    try {
      const r = await pipeline.run(
        { projectDir: dir, gamePath: GAME, provider: 'mock', authors: ['tester'] },
        { onEvent: (e) => events.push(e) },
      );
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.value.stages).toEqual([...STAGES]);
      const exe = r.value.artifacts.installerFile;
      expect(exe).toBeDefined();
      const bytes = await readFile(exe as string);
      expect(bytes.toString('latin1', 0, 2)).toBe('MZ');
      expect(r.value.artifacts.patchFile).toMatch(/\.bfpatch$/);
      expect(r.value.validation?.errors).toBe(0);

      const seq = types(events);
      expect(seq[0]).toBe('job.started');
      expect(seq.at(-1)).toBe('job.finished');
      for (const s of STAGES) expect(seq.indexOf(`stage.start:${s}`)).toBeLessThan(seq.indexOf(`stage.done:${s}`));
      const order = STAGES.map((s) => seq.indexOf(`stage.start:${s}`));
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(seq).toContain('batch.done');
      expect(seq).toContain('validation.issues');
      const progress = events.filter((e) => e.type === 'job.progress').map((e) => (e as { progress: number }).progress);
      expect(progress.length).toBeGreaterThan(STAGES.length);
      expect(Math.max(...progress)).toBe(1);
      expect(events.at(-1)).toMatchObject({ type: 'job.finished', ok: true });

      const job = pipeline.jobs.get(r.value.jobId);
      expect(job).toMatchObject({ status: 'completed', stage: 'installer', progress: 1, error: null });
      expect(pipeline.jobs.list(dir)).toHaveLength(1);
    } finally {
      runtime.close();
    }
  }, 120_000);
});

describe('cancellation and resume', () => {
  it('cancels in the middle of the translation, then resumes without re-translating finished batches', async () => {
    const { provider, calls } = counting();
    const { dir, runtime, pipeline } = setup('cancel', provider);
    try {
      const ac = new AbortController();
      const events: PipelineEvent[] = [];
      const req = { projectDir: dir, gamePath: GAME, provider: 'mock', batchSize: 5 };
      const first = await pipeline.run(req, {
        signal: ac.signal,
        onEvent: (e) => {
          events.push(e);
          if (e.type === 'batch.done') ac.abort();
        },
      });
      expect(first.ok).toBe(false);
      if (first.ok) return;
      expect(first.error.code).toBe('CANCELLED');
      const [job] = pipeline.jobs.list(dir);
      expect(job).toMatchObject({ status: 'cancelled', stage: 'translate' });
      expect(job?.error?.code).toBe('CANCELLED');
      expect(types(events)).not.toContain('stage.start:validate');
      expect(events.at(-1)).toMatchObject({ type: 'job.finished', ok: false });
      const callsAtCancel = calls();
      expect(callsAtCancel).toBe(1);

      const second = await pipeline.resume(job?.id ?? '');
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      // Reference: an uninterrupted translation makes N provider calls; cancel + resume must make the same N.
      const ref = counting();
      const reference = setup('cancel-reference', ref.provider);
      try {
        await reference.pipeline.run({ ...req, projectDir: reference.dir, to: 'translate' });
      } finally {
        reference.runtime.close();
      }
      expect(ref.calls()).toBeGreaterThan(callsAtCancel);
      expect(calls()).toBe(ref.calls());
      expect(second.value.stages[0]).toBe('translate');
      expect(second.value.stages).not.toContain('inspect');
      expect(second.value.artifacts.installerFile).toBeDefined();
      expect(pipeline.jobs.get(second.value.jobId)).toMatchObject({ status: 'completed' });
    } finally {
      runtime.close();
    }
  }, 120_000);

  it('does not start a stage when the signal is already aborted', async () => {
    const { dir, runtime, pipeline } = setup('precancel', counting().provider);
    try {
      const ac = new AbortController();
      ac.abort();
      const r = await pipeline.run({ projectDir: dir, gamePath: GAME, provider: 'mock' }, { signal: ac.signal });
      expect(r).toMatchObject({ ok: false, error: { code: 'CANCELLED' } });
      expect(pipeline.jobs.list(dir)[0]).toMatchObject({ status: 'cancelled', stage: 'inspect' });
    } finally {
      runtime.close();
    }
  });
});

describe('blocking validation issues', () => {
  it('stops before apply with VALIDATION_FAILED and builds nothing', async () => {
    // Find a segment that carries protected tokens, then make the mock drop its token on every attempt.
    const probe = setup('probe', counting().provider);
    let tamperId: string | undefined;
    try {
      const r = await probe.pipeline.run({ projectDir: probe.dir, gamePath: GAME, provider: 'mock', to: 'extract' });
      expect(r.ok).toBe(true);
      tamperId = (await loadSegmentsForTest(probe.dir)).find((s) => s.protectedTokens.length > 0)?.id;
    } finally {
      probe.runtime.close();
    }
    expect(tamperId).toBeDefined();

    const { dir, runtime, pipeline } = setup('blocked', counting({ tamper: { removeTokenFromId: tamperId as string } }).provider);
    try {
      const events: PipelineEvent[] = [];
      const r = await pipeline.run({ projectDir: dir, gamePath: GAME, provider: 'mock' }, { onEvent: (e) => events.push(e) });
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error.code).toBe('VALIDATION_FAILED');
      const seq = types(events);
      expect(seq).toContain('stage.done:translate');
      expect(seq).toContain('stage.error:validate');
      expect(seq.some((t) => t.endsWith(':apply'))).toBe(false);
      expect(existsSync(join(dir, '.babelforge/work/applied'))).toBe(false);
      expect(existsSync(join(dir, 'out'))).toBe(false);
      expect(pipeline.jobs.list(dir)[0]).toMatchObject({ status: 'failed', stage: 'validate' });
      expect(events.find((e) => e.type === 'validation.issues')).toMatchObject({ count: expect.any(Number) });
    } finally {
      runtime.close();
    }
  }, 120_000);
});

describe('errors never throw', () => {
  it('returns BfError for an unknown game, an unknown provider and a missing job', async () => {
    const { dir, runtime, pipeline } = setup('errors', counting().provider);
    try {
      const nope = await pipeline.run({ projectDir: dir, gamePath: join(root, 'does-not-exist') });
      expect(nope).toMatchObject({ ok: false, error: { code: 'GAME_NOT_FOUND' } });
      const emptyDir = await mkdtemp(join(root, 'empty-'));
      const unknown = await pipeline.run({ projectDir: dir, gamePath: emptyDir });
      expect(unknown).toMatchObject({ ok: false, error: { code: 'ENGINE_UNKNOWN' } });
      const prov = await pipeline.run({ projectDir: dir, gamePath: GAME, provider: 'nope', to: 'translate' });
      expect(prov).toMatchObject({ ok: false, error: { code: 'PROVIDER_UNAVAILABLE' } });
      expect(await pipeline.resume('01NOPE')).toMatchObject({ ok: false, error: { code: 'WORKSPACE_MISSING' } });
      expect(await pipeline.inspect(GAME)).toMatchObject({ ok: true, value: { adapterId: 'fixture-json' } });
      expect(await pipeline.scan(GAME)).toMatchObject({ ok: true });
    } finally {
      runtime.close();
    }
  });
});
