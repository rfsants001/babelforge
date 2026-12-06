import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ExtractedSegment, Segment } from '@babelforge/contracts';
import {
  APPLICABLE,
  SegmentFileError,
  assertTransition,
  buildSegment,
  canTransition,
  isApplicable,
  mergeIncremental,
  readAllSegments,
  readSegments,
  sourceHash,
  writeSegments,
} from '../src/index.js';

const ex = (id: string, source: string): ExtractedSegment => ({
  id,
  source,
  context: { file: 'a.json' },
  tokenProfile: 'default',
});
const seg = (id: string, source: string, patch: Partial<Segment> = {}): Segment => ({
  ...buildSegment(ex(id, source)),
  ...patch,
});

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bf-ws-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('sourceHash / buildSegment', () => {
  it('is sha256 hex of NFC text', () => {
    expect(sourceHash('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sourceHash('é')).toBe(sourceHash('é'));
    expect(sourceHash('a')).not.toBe(sourceHash('b'));
  });
  it('buildSegment computes hash and tokens', () => {
    const s = buildSegment(ex('f:1', 'Hi {name}\n'));
    expect(s).toMatchObject({ status: 'untranslated', target: '', protectedTokens: ['{name}', '\n'] });
    expect(s.sourceHash).toBe(sourceHash('Hi {name}\n'));
  });
});

describe('status transitions', () => {
  it('table', () => {
    expect(canTransition('untranslated', 'draft')).toBe(true);
    expect(canTransition('translated', 'reviewed')).toBe(true);
    expect(canTransition('translated', 'translated')).toBe(true);
    expect(canTransition('untranslated', 'reviewed')).toBe(false);
    expect(canTransition('untranslated', 'stale')).toBe(false);
    expect(canTransition('orphaned', 'reviewed')).toBe(false);
    for (const s of ['untranslated', 'draft', 'translated', 'reviewed', 'blocked', 'stale'] as const) {
      expect(canTransition(s, 'orphaned')).toBe(true);
    }
  });
  it('assertTransition throws on invalid', () => {
    expect(() => assertTransition('untranslated', 'reviewed')).toThrow(/untranslated -> reviewed/);
    expect(() => assertTransition('draft', 'translated')).not.toThrow();
  });
  it('APPLICABLE', () => {
    expect([...APPLICABLE].sort()).toEqual(['reviewed', 'translated']);
    expect(isApplicable('translated')).toBe(true);
    expect(isApplicable('stale')).toBe(false);
  });
});

describe('writeSegments / readSegments', () => {
  it('roundtrips, ends with newline, leaves no tmp file', async () => {
    const file = join(dir, 't.jsonl');
    const segs = [seg('f:1', 'Olá {x}'), seg('f:2', 'é 🎮', { target: 'is', status: 'translated' })];
    await writeSegments(file, segs);
    const raw = await readFile(file, 'utf8');
    expect(raw.endsWith('\n')).toBe(true);
    expect(raw.split('\n')).toHaveLength(3);
    expect(await readAllSegments(file)).toEqual(segs);
    expect(await readdir(dir)).toEqual(['t.jsonl']);
  });

  it('accepts async iterables and overwrites atomically', async () => {
    const file = join(dir, 't.jsonl');
    await writeSegments(file, [seg('f:1', 'a')]);
    async function* gen(): AsyncGenerator<Segment> {
      yield seg('f:9', 'z');
    }
    await writeSegments(file, gen());
    expect((await readAllSegments(file)).map((s) => s.id)).toEqual(['f:9']);
  });

  it('failed write keeps old file and removes tmp', async () => {
    const file = join(dir, 't.jsonl');
    await writeSegments(file, [seg('f:1', 'a')]);
    const bad = { ...seg('f:2', 'b'), status: 'nope' } as unknown as Segment;
    await expect(writeSegments(file, [seg('f:3', 'c'), bad])).rejects.toThrow();
    expect((await readAllSegments(file)).map((s) => s.id)).toEqual(['f:1']);
    expect(await readdir(dir)).toEqual(['t.jsonl']);
  });

  it('recomputes hash and tokens, ignoring file values; skips blank lines', async () => {
    const file = join(dir, 't.jsonl');
    const tampered = { ...seg('f:1', 'Hi {a}'), sourceHash: 'f'.repeat(64), protectedTokens: ['evil'] };
    await writeFile(file, `${JSON.stringify(tampered)}\n\n`);
    const [s, ...rest] = await readAllSegments(file);
    expect(rest).toHaveLength(0);
    expect(s?.sourceHash).toBe(sourceHash('Hi {a}'));
    expect(s?.protectedTokens).toEqual(['{a}']);
  });

  it('reports line number on invalid JSON', async () => {
    const file = join(dir, 't.jsonl');
    await writeFile(file, `${JSON.stringify(seg('f:1', 'a'))}\n{broken\n`);
    const err = await readAllSegments(file).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SegmentFileError);
    expect((err as SegmentFileError).line).toBe(2);
    expect((err as Error).message).toContain(`${file}:2:`);
  });

  it('reports line number on schema violation', async () => {
    const file = join(dir, 't.jsonl');
    await writeFile(file, `${JSON.stringify(seg('f:1', 'a'))}\n${JSON.stringify(seg('f:2', 'b'))}\n{"id":"x"}\n`);
    const got: string[] = [];
    await expect(
      (async () => {
        for await (const s of readSegments(file)) got.push(s.id);
      })(),
    ).rejects.toThrow(/:3: /);
    expect(got).toEqual(['f:1', 'f:2']);
  });

  it('missing file rejects', async () => {
    await expect(readAllSegments(join(dir, 'nope.jsonl'))).rejects.toThrow();
  });
});

describe('mergeIncremental', () => {
  it('keeps same id + same hash, refreshing context', () => {
    const old = seg('f:1', 'Hi', { target: 'Oi', status: 'reviewed', translatedBy: 'm' });
    const [m] = mergeIncremental([old], [{ ...ex('f:1', 'Hi'), context: { file: 'a.json', key: 'k' } }]);
    expect(m).toMatchObject({ target: 'Oi', status: 'reviewed', translatedBy: 'm', context: { key: 'k' } });
  });

  it('hash change -> stale + previousSource', () => {
    const old = seg('f:1', 'Hi', { target: 'Oi', status: 'translated' });
    const [m] = mergeIncremental([old], [ex('f:1', 'Hello')]);
    expect(m).toMatchObject({ status: 'stale', previousSource: 'Hi', source: 'Hello', target: 'Oi' });
    expect(m?.sourceHash).toBe(sourceHash('Hello'));
  });

  it('second change while stale keeps the originally translated source', () => {
    const old = seg('f:1', 'Hello', { target: 'Oi', status: 'stale', previousSource: 'Hi' });
    const [m] = mergeIncremental([old], [ex('f:1', 'Howdy')]);
    expect(m).toMatchObject({ status: 'stale', previousSource: 'Hi', source: 'Howdy' });
  });

  it('stale without previousSource falls back to old source', () => {
    const old = seg('f:1', 'Hello', { target: 'Oi', status: 'stale' });
    const [m] = mergeIncremental([old], [ex('f:1', 'Howdy')]);
    expect(m?.previousSource).toBe('Hello');
  });

  it('untranslated with changed source just updates source', () => {
    const [m] = mergeIncremental([seg('f:1', 'Hi')], [ex('f:1', 'Hello')]);
    expect(m).toMatchObject({ status: 'untranslated', source: 'Hello' });
    expect(m?.previousSource).toBeUndefined();
  });

  it('missing id -> orphaned at the end; new id -> untranslated; order follows extraction', () => {
    const existing = [
      seg('f:1', 'one', { target: 'um', status: 'translated' }),
      seg('f:2', 'two', { target: 'dois', status: 'reviewed' }),
      seg('f:3', 'three', { target: 'três', status: 'translated' }),
    ];
    const out = mergeIncremental(existing, [ex('f:new', 'brand new'), ex('f:3', 'three'), ex('f:1', 'one')]);
    expect(out.map((s) => [s.id, s.status])).toEqual([
      ['f:new', 'untranslated'],
      ['f:3', 'translated'],
      ['f:1', 'translated'],
      ['f:2', 'orphaned'],
    ]);
    expect(out.at(-1)?.target).toBe('dois');
    expect(isApplicable(out.at(-1)!.status)).toBe(false);
  });

  it('orphan stays orphaned if still missing', () => {
    const out = mergeIncremental([seg('f:1', 'a', { status: 'orphaned' })], []);
    expect(out[0]?.status).toBe('orphaned');
  });

  it('reappearing orphan: same hash restores, changed hash goes stale', () => {
    const withTarget = seg('f:1', 'a', { target: 'x', status: 'orphaned' });
    const without = seg('f:2', 'b', { status: 'orphaned' });
    const out = mergeIncremental([withTarget, without], [ex('f:1', 'a'), ex('f:2', 'b')]);
    expect(out.map((s) => s.status)).toEqual(['translated', 'untranslated']);
    const changed = mergeIncremental([withTarget], [ex('f:1', 'a2')]);
    expect(changed[0]).toMatchObject({ status: 'stale', previousSource: 'a' });
  });

  it('does not trust hash/tokens stored in existing segments', () => {
    const old = { ...seg('f:1', 'Hi {a}', { target: 'Oi {a}', status: 'translated' }), sourceHash: 'f'.repeat(64), protectedTokens: [] };
    const [m] = mergeIncremental([old], [ex('f:1', 'Hi {a}')]);
    // hash do arquivo diverge do recalculado => tratado como mudança (conservador)
    expect(m?.sourceHash).toBe(sourceHash('Hi {a}'));
    expect(m?.protectedTokens).toEqual(['{a}']);
  });
});
