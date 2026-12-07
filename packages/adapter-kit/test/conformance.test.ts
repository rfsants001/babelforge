import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Adapter, AdapterContext, ExtractedSegment, Segment } from '@babelforge/contracts';
import { buildSegment, extractProtectedTokens, runAdapterConformance, sourceHash } from '../src/index.js';

type Defect = 'none' | 'writes-install' | 'unstable-ids' | 'apply-all' | 'bad-roundtrip' | 'no-detect';

/** Tiny adapter over `data.json` ({key: string}). `defect` injects one violation. */
function fakeAdapter(defect: Defect, level: 'L0' | 'L1' | 'L2' = 'L2'): Adapter {
  let counter = 0;
  const read = async (ctx: AdapterContext) =>
    JSON.parse(await readFile(join(ctx.game.installDir, 'data.json'), 'utf8')) as Record<string, string>;
  return {
    manifest: {
      id: 'fake', name: 'Fake', version: '0.0.1', engines: ['fixture-json'], stability: 'experimental',
      level, formats: ['json'], patchStrategies: ['binary-diff'], license: 'MIT',
    },
    async detect() {
      return defect === 'no-detect' ? 0 : 1;
    },
    async inspect() {
      throw new Error('unused');
    },
    async extract(ctx): Promise<ExtractedSegment[]> {
      if (defect === 'writes-install') await writeFile(join(ctx.game.installDir, 'oops.txt'), String(Math.random()));
      const data = await read(ctx);
      counter++;
      return Object.entries(data).map(([k, v]) => ({
        id: defect === 'unstable-ids' ? `data:/${k}-${counter}` : `data:/${k}`,
        source: v,
        context: { file: 'data.json', key: k },
        tokenProfile: 'default' as const,
      }));
    },
    async apply(ctx, segments: Segment[]) {
      const data = await read(ctx);
      let n = 0;
      for (const s of segments) {
        if (defect !== 'apply-all' && s.status !== 'translated' && s.status !== 'reviewed') continue;
        data[s.id.slice('data:/'.length)] = s.target;
        n++;
      }
      const out = join(ctx.workDir, 'applied', 'data.json');
      await mkdir(dirname(out), { recursive: true });
      await writeFile(out, JSON.stringify(data, null, 2) + '\n');
      return { appliedFiles: ['data.json'], appliedSegments: n, skippedSegments: segments.length - n };
    },
    async build(ctx) {
      const out = join(ctx.workDir, 'build', 'data.json');
      await mkdir(dirname(out), { recursive: true });
      const text = await readFile(join(ctx.workDir, 'applied', 'data.json'), 'utf8').catch(() => '{}');
      await writeFile(out, defect === 'bad-roundtrip' ? text.replace('Hello', 'Hullo') : text);
      return { outputs: ['data.json'], strategy: 'binary-diff' as const };
    },
    async verify(ctx, segments) {
      const built = JSON.parse(await readFile(join(ctx.workDir, 'build', 'data.json'), 'utf8')) as Record<string, string>;
      const bad = segments.filter((s) => built[s.id.slice('data:/'.length)] !== s.target);
      return {
        ok: bad.length === 0,
        checkedSegments: segments.length,
        issues: bad.map((s) => ({ rule: 'encoding' as const, severity: 'error' as const, message: 'mismatch', segmentId: s.id })),
      };
    },
  };
}

let root: string;
let fixtureDir: string;
let workDir: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'bf-kit-'));
  fixtureDir = join(root, 'game');
  workDir = join(root, 'work');
  await mkdir(fixtureDir, { recursive: true });
  await writeFile(join(fixtureDir, 'data.json'), JSON.stringify({ greeting: 'Hello', farewell: 'Bye' }, null, 2) + '\n');
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe('runAdapterConformance', () => {
  it('proves L2 for a well-behaved adapter and leaves the fixture untouched', async () => {
    const before = await readFile(join(fixtureDir, 'data.json'), 'utf8');
    const r = await runAdapterConformance(fakeAdapter('none'), { fixtureDir, workDir });
    expect(r).toEqual({ level: 'L2', failures: [] });
    expect(await readFile(join(fixtureDir, 'data.json'), 'utf8')).toBe(before);
  });

  it('fails the manifest check when it claims more than proven', async () => {
    const r = await runAdapterConformance(fakeAdapter('writes-install', 'L2'), { fixtureDir, workDir });
    expect(r.level).toBe('L0');
    expect(r.failures.some((f) => f.includes('manifest.level L2 exceeds'))).toBe(true);
  });

  it('stops at none when detect returns 0', async () => {
    const r = await runAdapterConformance(fakeAdapter('no-detect', 'L0'), { fixtureDir, workDir });
    expect(r.level).toBeNull();
    expect(r.failures.length).toBeGreaterThan(0);
  });

  it('flags extract writing into installDir', async () => {
    const r = await runAdapterConformance(fakeAdapter('writes-install'), { fixtureDir, workDir });
    expect(r.failures.join('\n')).toContain('modified files under installDir');
  });

  it('flags unstable ids', async () => {
    const r = await runAdapterConformance(fakeAdapter('unstable-ids'), { fixtureDir, workDir });
    expect(r.level).toBe('L0');
    expect(r.failures.join('\n')).toContain('ids/order differ');
  });

  it('flags apply that uses non-applicable statuses', async () => {
    const r = await runAdapterConformance(fakeAdapter('apply-all'), { fixtureDir, workDir });
    expect(r.level).toBe('L1');
    expect(r.failures.join('\n')).toContain('non-applicable');
  });

  it('flags a broken round-trip', async () => {
    const r = await runAdapterConformance(fakeAdapter('bad-roundtrip'), { fixtureDir, workDir });
    expect(r.level).toBe('L1');
    expect(r.failures.join('\n')).toContain('differs from original');
  });
});

describe('re-exported helpers', () => {
  it('exposes workspace helpers', () => {
    const seg = buildSegment({ id: 'a:/b', source: 'Hi {x}', context: { file: 'a.json' }, tokenProfile: 'default' });
    expect(seg.sourceHash).toBe(sourceHash('Hi {x}'));
    expect(seg.protectedTokens).toEqual(extractProtectedTokens('Hi {x}', 'default'));
  });
});
