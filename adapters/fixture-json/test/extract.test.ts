import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AdapterContext } from '@babelforge/contracts';
import { runAdapterConformance, hashTree } from '@babelforge/adapter-kit';
import { fixtureJsonAdapter as adapter } from '../src/index.js';
import { toPointer, parsePointer } from '../src/pointer.js';

const fixtureDir = join(dirname(fileURLToPath(import.meta.url)), '../../../fixtures/fixture-game-json/game');
let work: string;

beforeEach(async () => {
  work = await mkdtemp(join(tmpdir(), 'bf-fxa-'));
});
afterEach(() => rm(work, { recursive: true, force: true }));

export function ctxFor(installDir: string, workDir: string): AdapterContext {
  const now = new Date().toISOString();
  const noop = () => {};
  return {
    game: { id: 'manual:fx', store: 'manual', title: 'Fixture', installDir, executables: [], detectedAt: now },
    project: {} as AdapterContext['project'],
    workDir,
    log: { debug: noop, info: noop, warn: noop, error: noop },
    signal: new AbortController().signal,
  };
}

describe('detect / inspect', () => {
  it('detects the fixture and rejects other dirs', async () => {
    const log = ctxFor(fixtureDir, work).log;
    const game = ctxFor(fixtureDir, work).game;
    expect(await adapter.detect({ game, log })).toBe(1);
    expect(await adapter.detect({ game: { ...game, installDir: work }, log })).toBe(0);
  });

  it('rejects a textDir escaping the install', async () => {
    await writeFile(join(work, 'babelforge-fixture.json'), JSON.stringify({ engine: 'fixture-json', textDir: '../x' }));
    const ctx = ctxFor(work, work);
    expect(await adapter.detect(ctx)).toBe(0);
  });

  it('reports binary-diff strategy with estimates', async () => {
    const r = await adapter.inspect(ctxFor(fixtureDir, work));
    expect(r.adapterId).toBe('fixture-json');
    expect(r.strategy).toBe('binary-diff');
    expect(r.blockers).toEqual([]);
    expect(r.estimatedSegments).toBeGreaterThan(40);
    expect(r.estimatedChars).toBeGreaterThan(1000);
    expect(r.engine).toMatchObject({ engine: 'fixture-json', confidence: 1 });
  });

  it('reports a blocker for a non-fixture dir', async () => {
    const r = await adapter.inspect(ctxFor(work, work));
    expect(r.adapterId).toBeNull();
    expect(r.blockers[0]?.code).toBe('ENGINE_UNKNOWN');
  });
});

describe('extract', () => {
  it('produces stable <file>:<pointer> ids with speaker context', async () => {
    const segs = await adapter.extract(ctxFor(fixtureDir, work));
    const byId = new Map(segs.map((s) => [s.id, s]));
    expect(byId.size).toBe(segs.length);
    const line = byId.get('dialogue:/0/lines/2/text');
    expect(line?.source).toMatch(/^Don't trust the seal/);
    expect(line?.context).toMatchObject({
      file: 'data/text/dialogue.json', speaker: 'Doran', scene: 'scene-01-gate', key: 'text',
    });
    expect(line?.tokenProfile).toBe('default');
    expect(byId.get('ui:/ui.button.accept')?.source).toBe('Accept');
    expect(byId.get('items:/0/name')?.source).toBe('Ashford Blade');
    expect(byId.get('items:/0/description')).toBeDefined();
    expect(byId.has('items:/0/id')).toBe(false);
  });

  it('skips empty and whitespace-only strings', async () => {
    const segs = await adapter.extract(ctxFor(fixtureDir, work));
    expect(segs.every((s) => s.source.trim() !== '')).toBe(true);
    expect(segs.find((s) => s.id === 'ui:/ui.label.empty')).toBeUndefined();
    expect(segs.find((s) => s.id === 'ui:/ui.label.spacer')).toBeUndefined();
    expect(segs.find((s) => s.id === 'dialogue:/0/lines/5/text')).toBeUndefined();
  });

  it('is stable and does not write to the install dir', async () => {
    const before = await hashTree(fixtureDir);
    const a = await adapter.extract(ctxFor(fixtureDir, work));
    const b = await adapter.extract(ctxFor(fixtureDir, work));
    expect(b).toEqual(a);
    expect(await hashTree(fixtureDir)).toBe(before);
  });

  it('throws ENGINE_UNKNOWN without a signature', async () => {
    await expect(adapter.extract(ctxFor(work, work))).rejects.toMatchObject({ code: 'ENGINE_UNKNOWN' });
  });

  it('reads textDir from the signature and tolerates missing files', async () => {
    await writeFile(join(work, 'babelforge-fixture.json'), JSON.stringify({ engine: 'fixture-json', textDir: 'txt' }));
    await mkdir(join(work, 'txt'));
    await writeFile(join(work, 'txt', 'ui.json'), JSON.stringify({ 'a/b~c': 'Hi' }));
    const segs = await adapter.extract(ctxFor(work, work));
    expect(segs.map((s) => s.id)).toEqual(['ui:/a~1b~0c']);
    expect(segs[0]?.context.file).toBe('txt/ui.json');
  });
});

describe('json pointer', () => {
  it('round-trips escapes', () => {
    expect(parsePointer(toPointer(['a/b', '~', '0']))).toEqual(['a/b', '~', '0']);
  });
});

describe('conformance (L1 stage)', () => {
  it('proves L1 (apply not implemented yet)', async () => {
    const r = await runAdapterConformance(adapter, { fixtureDir, workDir: work });
    expect(r.level).toBe('L1');
  });
});
