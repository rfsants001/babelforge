import { SegmentSchema, type Segment, type Usage } from '@babelforge/contracts';
import type { Db } from './database.js';

export interface JobRecord {
  id: string;
  projectId: string;
  kind: string;
  state: string;
  progress: number;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
}

export interface JobsRepo {
  create(job: Omit<JobRecord, 'progress' | 'finishedAt' | 'error'> & Partial<Pick<JobRecord, 'progress'>>): void;
  updateState(id: string, state: string, patch?: { progress?: number; finishedAt?: string; error?: string | null }): void;
  get(id: string): JobRecord | undefined;
}

export function createJobsRepo(db: Db): JobsRepo {
  const insert = db.prepare(
    'INSERT INTO jobs (id, project_id, kind, state, progress, started_at, finished_at, error) VALUES (@id, @projectId, @kind, @state, @progress, @startedAt, NULL, NULL)',
  );
  const update = db.prepare(
    'UPDATE jobs SET state = @state, progress = COALESCE(@progress, progress), finished_at = COALESCE(@finishedAt, finished_at), error = @error WHERE id = @id',
  );
  const select = db.prepare('SELECT * FROM jobs WHERE id = ?');
  return {
    create: (job) => {
      insert.run({ progress: 0, ...job });
    },
    updateState: (id, state, patch = {}) => {
      const result = update.run({
        id,
        state,
        progress: patch.progress ?? null,
        finishedAt: patch.finishedAt ?? null,
        error: patch.error ?? null,
      });
      if (result.changes === 0) throw new Error(`job não encontrado: ${id}`);
    },
    get: (id) => {
      const row = select.get(id) as Record<string, unknown> | undefined;
      if (!row) return undefined;
      return {
        id: row['id'] as string,
        projectId: row['project_id'] as string,
        kind: row['kind'] as string,
        state: row['state'] as string,
        progress: row['progress'] as number,
        startedAt: row['started_at'] as string,
        finishedAt: (row['finished_at'] as string | null) ?? null,
        error: (row['error'] as string | null) ?? null,
      };
    },
  };
}

export interface CheckpointRecord {
  jobId: string;
  batchId: string;
  state: string;
  attempts: number;
  usage: Usage | null;
  result?: Segment[];
  identities?: Record<string, string>;
}

export interface CheckpointsRepo {
  upsert(cp: CheckpointRecord): void;
  listByJob(jobId: string): CheckpointRecord[];
}

function parseIdentities(raw: string): Record<string, string> {
  const parsed: unknown = JSON.parse(raw);
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    && Object.values(parsed).every(v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v))) return parsed as Record<string, string>;
  throw new Error('Invalid checkpoint identity');
}

export function createCheckpointsRepo(db: Db): CheckpointsRepo {
  const upsert = db.prepare(
    `INSERT INTO checkpoints (job_id, batch_id, state, attempts, usage_json, result_json, identities_json)
     VALUES (@jobId, @batchId, @state, @attempts, @usageJson, @resultJson, @identitiesJson)
     ON CONFLICT (job_id, batch_id) DO UPDATE SET
       state = excluded.state, attempts = excluded.attempts, usage_json = excluded.usage_json, result_json = excluded.result_json, identities_json = excluded.identities_json`,
  );
  const list = db.prepare('SELECT * FROM checkpoints WHERE job_id = ? ORDER BY batch_id');
  return {
    upsert: (cp) => {
      upsert.run({
        jobId: cp.jobId,
        batchId: cp.batchId,
        state: cp.state,
        attempts: cp.attempts,
        usageJson: cp.usage ? JSON.stringify(cp.usage) : null,
        identitiesJson: cp.identities ? JSON.stringify(cp.identities) : null,
        resultJson: cp.result ? JSON.stringify(cp.result) : null,
      });
    },
    listByJob: (jobId) =>
      (list.all(jobId) as Record<string, unknown>[]).map((row) => ({
        jobId: row['job_id'] as string,
        batchId: row['batch_id'] as string,
        state: row['state'] as string,
        attempts: row['attempts'] as number,
        usage: row['usage_json'] ? (JSON.parse(row['usage_json'] as string) as Usage) : null,
        ...(row['identities_json'] ? { identities: parseIdentities(row['identities_json'] as string) } : {}),
        ...(row['result_json'] ? { result: SegmentSchema.array().parse(JSON.parse(row['result_json'] as string)) } : {}),
      })),
  };
}

export interface CacheRepo {
  get(key: string): string | undefined;
  set(key: string, value: string, createdAt?: string): void;
}

export function createCacheRepo(db: Db, now: () => string = () => new Date().toISOString()): CacheRepo {
  const select = db.prepare('SELECT value FROM cache WHERE key = ?');
  const upsert = db.prepare(
    'INSERT INTO cache (key, value, created_at) VALUES (@key, @value, @createdAt) ON CONFLICT (key) DO UPDATE SET value = excluded.value, created_at = excluded.created_at',
  );
  return {
    get: (key) => (select.get(key) as { value: string } | undefined)?.value,
    set: (key, value, createdAt) => {
      upsert.run({ key, value, createdAt: createdAt ?? now() });
    },
  };
}

export interface UsageRecord extends Usage {
  task?: 'translate' | 'correction' | 'fragment' | 'review' | 'glossary';
  jobId: string;
  provider: string;
  model: string;
  at: string;
}

export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface UsageRepo {
  add(record: UsageRecord): void;
  sumByJob(jobId: string): UsageTotals;
}

export function createUsageRepo(db: Db): UsageRepo {
  const insert = db.prepare(
    'INSERT INTO usage (job_id, provider, model, input_tokens, output_tokens, cost_usd, at, cached_input, task) VALUES (@jobId, @provider, @model, @inputTokens, @outputTokens, @costUsd, @at, @cached, @task)',
  );
  const sum = db.prepare(
    'SELECT COALESCE(SUM(input_tokens), 0) AS inputTokens, COALESCE(SUM(output_tokens), 0) AS outputTokens, COALESCE(SUM(cost_usd), 0) AS costUsd FROM usage WHERE job_id = ?',
  );
  return {
    add: (r) => {
      insert.run({
        jobId: r.jobId,
        provider: r.provider,
        model: r.model,
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        costUsd: r.costUsd ?? null,
        cached: r.cachedInputTokens ?? null,
        task: r.task ?? null,
        at: r.at,
      });
    },
    sumByJob: (jobId) => sum.get(jobId) as UsageTotals,
  };
}
