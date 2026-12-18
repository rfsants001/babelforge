import type { Segment, Usage } from '@babelforge/contracts';

// Structural interfaces: @babelforge/storage repos satisfy them (see storage-adapter.ts),
// and tests can use in-memory fakes. The engine itself never imports storage.

export interface CheckpointRecord {
  jobId: string;
  batchId: string;
  /** `done` | `failed` */
  state: string;
  attempts: number;
  usage: Usage | null;
  result?: Segment[];
  identities?: Record<string, string>;
}

export interface CheckpointStore {
  upsert(cp: CheckpointRecord): void;
  listByJob(jobId: string): CheckpointRecord[];
}

export interface CacheStore {
  get(key: string, jobId?: string): string | undefined;
  set(key: string, value: string, jobId?: string): void;
}

export interface UsageRecord extends Usage {
  task?: 'translate' | 'correction' | 'fragment' | 'review' | 'glossary';
  jobId: string;
  provider: string;
  model: string;
  at: string;
}

export interface UsageStore {
  add(record: UsageRecord): void;
  reserve?(jobId: string, estimate: number, task?: UsageRecord['task']): string | null;
  settle?(jobId: string, id: string, row?: UsageRecord | null): void;
  summary?(project: string): { uncertain: number };
}

export interface TranslationStores {
  /** Commits the batch response and checkpoint together when backed by SQLite. */
  transaction?(work: () => void): void;
  checkpoints: CheckpointStore;
  cache: CacheStore;
  usage: UsageStore;
}

export type JobEvent =
  | {
      type: 'batch.done';
      jobId: string;
      batchId: string;
      index: number;
      total: number;
      /** `provider` = translated now; `cache` = response cache hit; `checkpoint` = resumed from a completed checkpoint. */
      source: 'provider' | 'cache' | 'checkpoint';
      /** Translated segments of the batch, so the caller can persist them incrementally. */
      segments: Segment[];
      usage?: Usage;
    }
  | {
      type: 'correction.progress';
      jobId: string;
      batchId: string;
      attempt: number;
      maxRetries: number;
      /** Segments re-prompted in this attempt. */
      pending: number;
    }
  | { type: 'translation.progress'; jobId: string; ready: number; total: number; deferred: number }
  | { type: 'provider.usage'; jobId: string; usage: Usage }
  | { type: 'job.progress'; jobId: string; done: number; total: number; fraction: number };
