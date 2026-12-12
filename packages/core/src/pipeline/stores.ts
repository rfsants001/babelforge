import {
  createCacheRepo,
  createCheckpointsRepo,
  createJobsRepo,
  createUsageRepo,
  type Db,
} from '@babelforge/storage';
import type { CacheStore, CheckpointRecord, CheckpointStore, TranslationStores, UsageRecord } from '@babelforge/translation-engine';

/** Row shape of the `jobs` table (see @babelforge/storage). */
export interface JobRow {
  id: string;
  projectId: string;
  kind: string;
  state: string;
  progress: number;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
}

export interface JobStore {
  create(job: { id: string; projectId: string; kind: string; state: string; startedAt: string }): void;
  updateState(id: string, state: string, patch?: { progress?: number; finishedAt?: string; error?: string | null }): void;
  get(id: string): JobRow | undefined;
  /** Newest first; optionally only the jobs of one project directory. */
  list(projectId?: string): JobRow[];
}

export interface PipelineStores {
  jobs: JobStore;
  translation: TranslationStores;
}

/** SQLite-backed stores (production). */
export function createSqliteStores(db: Db): PipelineStores {
  const jobs = createJobsRepo(db);
  const cache = createCacheRepo(db);
  const all = db.prepare('SELECT id FROM jobs ORDER BY started_at DESC, rowid DESC');
  const byProject = db.prepare('SELECT id FROM jobs WHERE project_id = ? ORDER BY started_at DESC, rowid DESC');
  return {
    jobs: {
      create: (j) => jobs.create(j),
      updateState: (id, state, patch) => jobs.updateState(id, state, patch),
      get: (id) => jobs.get(id),
      list: (projectId) =>
        (projectId === undefined ? all.all() : byProject.all(projectId))
          .map((r) => jobs.get((r as { id: string }).id))
          .filter((r): r is JobRow => r !== undefined),
    },
    translation: {
      transaction: (work) => db.transaction(work)(),
      checkpoints: createCheckpointsRepo(db),
      cache: { get: (k) => cache.get(k), set: (k, v) => cache.set(k, v) },
      usage: createUsageRepo(db),
    },
  };
}

/** In-memory stores for tests and ephemeral runs. */
export function createMemoryStores(): PipelineStores {
  const rows = new Map<string, JobRow>();
  const checkpoints = new Map<string, CheckpointRecord>();
  const cache = new Map<string, string>();
  const usage: UsageRecord[] = [];
  const cp: CheckpointStore = {
    upsert: (c) => void checkpoints.set(`${c.jobId}\u0000${c.batchId}`, c),
    listByJob: (jobId) => [...checkpoints.values()].filter((c) => c.jobId === jobId),
  };
  const cs: CacheStore = { get: (k) => cache.get(k), set: (k, v) => void cache.set(k, v) };
  return {
    jobs: {
      create: (j) => void rows.set(j.id, { ...j, progress: 0, finishedAt: null, error: null }),
      updateState: (id, state, patch = {}) => {
        const r = rows.get(id);
        if (!r) throw new Error(`job não encontrado: ${id}`);
        rows.set(id, {
          ...r,
          state,
          progress: patch.progress ?? r.progress,
          finishedAt: patch.finishedAt ?? r.finishedAt,
          error: patch.error ?? null,
        });
      },
      get: (id) => rows.get(id),
      list: (projectId) =>
        [...rows.values()].filter((r) => projectId === undefined || r.projectId === projectId).reverse(),
    },
    translation: { checkpoints: cp, cache: cs, usage: { add: (u) => void usage.push(u) } },
  };
}
