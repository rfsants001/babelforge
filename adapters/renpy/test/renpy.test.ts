import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { sourceHash, runAdapterConformance } from '@babelforge/adapter-kit';
import type { AdapterContext, Segment } from '@babelforge/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import adapter from '../src/index.js';

const content = [
  '# Synthetic generated Ren’Py fixture',
  'translate spanish start_e9fa32cd:',
  '    # narrator "Hello, [player]!"',
  '    narrator ""',
  '',
  '# game/script.rpy:4',
  'translate spanish strings:',
  '    old "Start"',
  '    new ""',
  '',
  'translate spanish start_071c1234:',
  '    # voice "audio/intro.ogg"',
  '    voice "audio/intro.ogg"',
  '',
].join('\r\n');
const script = 'game/tl/spanish/script.rpy';
let root: string;
let ctx: AdapterContext;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'bf-renpy-'));
  const installDir = join(root, 'install');
  const workDir = join(root, 'work');
  const original = join(installDir, script);
  await mkdir(dirname(original), { recursive: true });
  await mkdir(join(installDir, 'renpy'));
  await mkdir(workDir);
  await writeFile(join(installDir, 'renpy/bootstrap.py'), '# Synthetic detector marker.');
  await writeFile(original, content);
  ctx = {
    workDir,
    game: { id: 'manual:renpy', store: 'manual', title: 'Ren’Py fixture', installDir, executables: [], detectedAt: new Date().toISOString() },
    project: { id: '01ARZ3NDEKTSV4RRFFQ69G5FAV', languages: { source: 'en', target: 'es' } } as AdapterContext['project'],
    signal: new AbortController().signal,
    log: {} as AdapterContext['log'],
  };
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe('generated Ren’Py translations', () => {
  it('round trips an existing UTF-8 translation without normalizing line endings', async () => {
    const file = join(ctx.game.installDir, 'game/tl/pt_br/script.rpy');
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, 'translate pt_br strings:\r\n    old "Start"\r\n    new "Start"\r\n');
    expect(await runAdapterConformance(adapter, { fixtureDir: ctx.game.installDir, workDir: ctx.workDir }))
      .toEqual({ level: 'L2', failures: [] });
  });
  it('extracts dialogue and choices and checks the generated patch copy', async () => {
    expect(await adapter.detect(ctx)).toBe(0.95);
    const report = await adapter.inspect(ctx);
    expect(report.blockers).toEqual([]);
    expect(report.estimatedSegments).toBe(2);
    const extracted = await adapter.extract(ctx);
    expect(extracted.map(({ source, context }) => [source, context.category])).toEqual([
      ['Hello, [player]!', 'dialogue'], ['Start', 'menu'],
    ]);
    const segments: Segment[] = extracted.map((entry, index) => ({
      ...entry, sourceHash: sourceHash(entry.source), protectedTokens: [], target: ['¡Hola, [player]!', 'Empezar "ahora"'][index]!,
      status: 'translated',
    }));
    expect(await adapter.apply(ctx, segments)).toMatchObject({ appliedFiles: [script], appliedSegments: 2 });
    expect(await adapter.build(ctx)).toMatchObject({ outputs: [script] });
    expect(await adapter.verify(ctx, segments)).toMatchObject({ ok: true, checkedSegments: 2 });
    expect(await readFile(join(ctx.game.installDir, script), 'utf8')).toBe(content);
    const built = await readFile(join(ctx.workDir, 'build', script), 'utf8');
    expect(built).toContain('    voice "audio/intro.ogg"\r\n');
    expect(built).toContain('    new "Empezar \\"ahora\\""\r\n');
  });

  it('explains missing languages and refuses stale source hashes', async () => {
    const unavailable = { ...ctx, project: { ...ctx.project, languages: { source: 'en', target: 'fr' } } };
    expect((await adapter.inspect(unavailable)).blockers).toMatchObject([{ code: 'ADAPTER_UNAVAILABLE' }]);
    const [entry] = await adapter.extract(ctx);
    await expect(adapter.apply(ctx, [{ ...entry!, sourceHash: sourceHash('old source'), protectedTokens: [], target: 'Hola', status: 'translated' }]))
      .rejects.toMatchObject({ code: 'SOURCE_HASH_MISMATCH' });
  });
});
