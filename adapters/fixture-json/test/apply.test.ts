import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildSegment, hashTree, runAdapterConformance } from '@babelforge/adapter-kit';
import type { AdapterContext, Segment } from '@babelforge/contracts';
import { fixtureJsonAdapter as adapter } from '../src/index.js';

const fixtureDir = join(dirname(fileURLToPath(import.meta.url)), '../../../fixtures/fixture-game-json/game');
let root: string;
let install: string;
let work: string;

function ctx(): AdapterContext {
  const noop = () => {};
  return {
    game: { id: 'manual:fx', store: 'manual', title: 'F', installDir: install, executables: [], detectedAt: new Date().toISOString() },
    project: {} as AdapterContext['project'],
    workDir: work,
    log: { debug: noop, info: noop, warn: noop, error: noop },
    signal: new AbortController().signal,
  };
}

async function segs(status: Segment['status'], tr: (s: string) => string): Promise<Segment[]> {
  return (await adapter.extract(ctx())).map((e) => ({ ...buildSegment(e), target: tr(e.source), status }));
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'bf-fxap-'));
  install = join(root, 'game');
  work = join(root, 'work');
  await cp(fixtureDir, install, { recursive: true });
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe('apply/build/verify', () => {
  it('proves L2 on the real fixture', async () => {
    expect(adapter.manifest.level).toBe('L2');
    expect(await runAdapterConformance(adapter, { fixtureDir, workDir: join(root, 'conf') })).toEqual({ level: 'L2', failures: [] });
  });

  it('applies translations, keeps formatting and verifies', async () => {
    const before = await hashTree(install);
    const all = await segs('translated', (s) => `PT:${s}`);
    const r = await adapter.apply(ctx(), all);
    expect(r.appliedSegments).toBe(all.length);
    expect([...r.appliedFiles].sort()).toEqual(['data/text/dialogue.json', 'data/text/items.json', 'data/text/ui.json']);
    const ui = await readFile(join(work, 'applied/data/text/ui.json'), 'utf8');
    expect(ui.endsWith('}\n')).toBe(true);
    expect(ui.charCodeAt(0)).toBe(123); // no BOM
    expect(ui).toContain('  "ui.button.accept": "PT:Accept"');
    expect(ui).toContain('"ui.label.empty": ""'); // untouched
    expect(ui.indexOf('ui.button.accept')).toBeLessThan(ui.indexOf('ui.button.cancel')); // key order
    const b = await adapter.build(ctx());
    expect(b.strategy).toBe('binary-diff');
    expect([...b.outputs].sort()).toEqual([...r.appliedFiles].sort());
    expect(await readFile(join(work, 'build/data/text/ui.json'), 'utf8')).toBe(ui);
    expect(await adapter.verify(ctx(), all)).toMatchObject({ ok: true, checkedSegments: all.length, issues: [] });
    expect(await hashTree(install)).toBe(before);
  });

  it('applies reviewed too and skips other statuses', async () => {
    const [a, b, c] = await segs('reviewed', (s) => `X${s}`);
    const r = await adapter.apply(ctx(), [a!, { ...b!, status: 'draft' }, { ...c!, status: 'stale' }]);
    expect(r).toMatchObject({ appliedSegments: 1, skippedSegments: 2 });
  });

  it('fails with SOURCE_HASH_MISMATCH when the game text changed', async () => {
    const all = await segs('translated', (s) => `PT:${s}`);
    const file = join(install, 'data/text/ui.json');
    await writeFile(file, (await readFile(file, 'utf8')).replace('"Accept"', '"Agree"'));
    await expect(adapter.apply(ctx(), all)).rejects.toMatchObject({ code: 'SOURCE_HASH_MISMATCH' });
    const stale = all.map((s) => ({ ...s, status: 'stale' as const }));
    await expect(adapter.apply(ctx(), stale)).resolves.toMatchObject({ appliedSegments: 0 });
  });

  it('fails when a segment id no longer exists', async () => {
    const [s] = await segs('translated', (x) => x);
    await expect(adapter.apply(ctx(), [{ ...s!, id: 'ui:/gone' }])).rejects.toMatchObject({ code: 'SOURCE_HASH_MISMATCH' });
  });

  it('verify reports segments missing or different in the build', async () => {
    const all = await segs('translated', (s) => `PT:${s}`);
    await adapter.apply(ctx(), all.slice(0, 1));
    await adapter.build(ctx());
    const v = await adapter.verify(ctx(), all);
    expect(v.ok).toBe(false);
    expect(v.issues.length).toBeGreaterThan(0);
    const wrong = [{ ...all[0]!, target: 'something else' }];
    expect((await adapter.verify(ctx(), wrong)).ok).toBe(false);
  });
});
