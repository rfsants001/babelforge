import { readFile, rm, mkdir } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type {
  Adapter, AdapterContext, ExtractedSegment, GameInstall, Logger, ProjectManifest, Segment, SupportLevel,
} from '@babelforge/contracts';
import { buildSegment } from '@babelforge/workspace';
import { hashTree, listFiles } from './tree.js';

export interface ConformanceOptions {
  /** Game install directory (the fixture). Never written to. */
  fixtureDir: string;
  /** Scratch directory; `applied/` and `build/` are created (and reset) inside it. */
  workDir: string;
}

export interface ConformanceResult {
  /** Highest level proven (L0..L2), or null when even L0 fails. */
  level: SupportLevel | null;
  failures: string[];
}

const ORDER: SupportLevel[] = ['L0', 'L1', 'L2', 'L3', 'L4'];
const silent: Logger = { debug() {}, info() {}, warn() {}, error() {} };

function makeContext(adapter: Adapter, fixtureDir: string, workDir: string): AdapterContext {
  const now = new Date().toISOString();
  const game: GameInstall = {
    id: 'manual:conformance-fixture',
    store: 'manual',
    title: 'Conformance Fixture',
    installDir: fixtureDir,
    executables: [],
    detectedAt: now,
  };
  const project: ProjectManifest = {
    schemaVersion: 1,
    id: '01HZZZZZZZZZZZZZZZZZZZZZZZ',
    name: 'conformance',
    gameId: game.id,
    gameTitle: game.title,
    adapterId: adapter.manifest.id,
    adapterVersion: adapter.manifest.version,
    languages: { source: 'en', target: 'pt-BR' },
    baseline: { files: {} },
    translation: { providerChain: ['mock'], batchSize: 40, maxRetries: 2 },
    credits: { authors: [], translationLicense: 'CC-BY-4.0' },
    createdAt: now,
    updatedAt: now,
  };
  return { game, project, workDir, log: silent, signal: new AbortController().signal };
}

async function readComparable(path: string): Promise<{ raw: Buffer; json?: unknown }> {
  const raw = await readFile(path);
  if (extname(path).toLowerCase() === '.json') {
    try {
      return { raw, json: JSON.parse(raw.toString('utf8')) };
    } catch {
      /* fall back to bytes */
    }
  }
  return { raw };
}

/** Semantic equality: parsed JSON for .json files, bytes otherwise. */
async function sameFile(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([readComparable(a), readComparable(b)]);
  if (x.json !== undefined && y.json !== undefined) return isDeepStrictEqual(x.json, y.json);
  return x.raw.equals(y.raw);
}

/**
 * Runs the adapter invariants from TECHNICAL_SPECIFICATION §4 / ADR-010 against a
 * fixture install and reports the highest level proven.
 *  L0: detect > 0.  L1: + extract is read-only and IDs are stable.
 *  L2: + round-trip (apply target=source -> build -> verify ok, build == original)
 *      and apply ignores non-applicable statuses.
 * Also fails when the manifest claims a level higher than the one proven.
 */
export async function runAdapterConformance(adapter: Adapter, opts: ConformanceOptions): Promise<ConformanceResult> {
  const { fixtureDir, workDir } = opts;
  const failures: string[] = [];
  let proven: SupportLevel | null = null;
  const ctx = makeContext(adapter, fixtureDir, workDir);
  const finish = (): ConformanceResult => {
    if (proven === null || ORDER.indexOf(adapter.manifest.level) > ORDER.indexOf(proven)) {
      failures.push(`manifest.level ${adapter.manifest.level} exceeds proven level ${proven ?? 'none'}`);
    }
    return { level: proven, failures };
  };
  const guard = async (label: string, fn: () => Promise<void>): Promise<boolean> => {
    const before = failures.length;
    try {
      await fn();
    } catch (e) {
      failures.push(`${label}: threw ${e instanceof Error ? e.message : String(e)}`);
    }
    return failures.length === before;
  };

  // ---- L0
  const l0 = await guard('L0 detect', async () => {
    const score = await adapter.detect({ game: ctx.game, log: ctx.log });
    if (!(score > 0 && score <= 1)) failures.push(`L0 detect: expected affinity in (0,1], got ${score}`);
  });
  if (!l0) return finish();
  proven = 'L0';

  // ---- L1
  let first: ExtractedSegment[] = [];
  const treeBefore = await hashTree(fixtureDir);
  const l1 = await guard('L1 extract', async () => {
    first = await adapter.extract(ctx);
    const second = await adapter.extract(ctx);
    if (first.length === 0) failures.push('L1 extract: returned no segments');
    if ((await hashTree(fixtureDir)) !== treeBefore) failures.push('L1 extract: modified files under installDir');
    const ids1 = first.map((s) => s.id);
    const ids2 = second.map((s) => s.id);
    if (new Set(ids1).size !== ids1.length) failures.push('L1 extract: duplicate segment ids');
    if (!isDeepStrictEqual(ids1, ids2)) failures.push('L1 extract: ids/order differ between two extractions');
  });
  if (!l1) return finish();
  proven = 'L1';

  // ---- L2
  const l2 = await guard('L2 round-trip', async () => {
    const applied = join(workDir, 'applied');
    const build = join(workDir, 'build');
    await rm(applied, { recursive: true, force: true });
    await rm(build, { recursive: true, force: true });
    await mkdir(workDir, { recursive: true });

    const segs: Segment[] = first.map((e) => ({ ...buildSegment(e), target: e.source, status: 'translated' }));
    await adapter.apply(ctx, segs);
    await adapter.build(ctx);
    const v = await adapter.verify(ctx, segs);
    if (!v.ok) failures.push(`L2 verify: not ok (${v.issues.length} issues)`);

    const builtFiles = await listFiles(build);
    if (builtFiles.length === 0) failures.push('L2 build: produced no files');
    for (const f of builtFiles) {
      let same = false;
      try {
        same = await sameFile(join(build, f), join(fixtureDir, f));
      } catch {
        /* missing original counts as different */
      }
      if (!same) failures.push(`L2 round-trip: build/${f} differs from original`);
    }
    if ((await hashTree(fixtureDir)) !== treeBefore) failures.push('L2: modified files under installDir');

    // apply must ignore non-applicable statuses
    await rm(applied, { recursive: true, force: true });
    await rm(build, { recursive: true, force: true });
    const statuses = ['untranslated', 'draft', 'blocked', 'stale', 'orphaned'] as const;
    const bad: Segment[] = first.map((e, i) => ({
      ...buildSegment(e),
      target: `__NOT_APPLICABLE_${i}__`,
      status: statuses[i % statuses.length]!,
    }));
    await adapter.apply(ctx, bad);
    await adapter.build(ctx);
    for (const f of await listFiles(build)) {
      if (!(await sameFile(join(build, f), join(fixtureDir, f)))) {
        failures.push(`L2 apply: non-applicable status leaked into build/${f}`);
      }
    }
    for (const f of await listFiles(applied)) {
      if ((await readFile(join(applied, f), 'utf8')).includes('__NOT_APPLICABLE_')) {
        failures.push(`L2 apply: non-applicable target written to applied/${f}`);
      }
    }
  });
  if (l2) proven = 'L2';
  return finish();
}
