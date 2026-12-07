import type { TranslationProvider } from '@babelforge/contracts';
import { createMockProvider } from '@babelforge/provider-mock';
import { openDatabase } from '@babelforge/storage';
import { describe, expect, it } from 'vitest';
import {
  runTranslationJob,
  type CheckpointRecord,
  type JobEvent,
  type TranslationStores,
} from '../src/index.js';
import { createStorageStores } from '../src/storage-adapter.js';
import { baseCtx, segs } from './helpers.js';

function memoryStores(): TranslationStores & { usageRows: unknown[] } {
  const cps = new Map<string, CheckpointRecord>();
  const cache = new Map<string, string>();
  const usageRows: unknown[] = [];
  return {
    usageRows,
    checkpoints: {
      upsert: (cp) => void cps.set(`${cp.jobId}/${cp.batchId}`, cp),
      listByJob: (jobId) => [...cps.values()].filter((c) => c.jobId === jobId),
    },
    cache: { get: (k) => cache.get(k), set: (k, v) => void cache.set(k, v) },
    usage: { add: (r) => void usageRows.push(r) },
  };
}

/** Counts translate() calls on any provider. */
function counted(provider: TranslationProvider): { provider: TranslationProvider; calls: () => number } {
  let n = 0;
  return {
    provider: {
      ...provider,
      info: provider.info,
      translate: (req, signal) => {
        n += 1;
        return provider.translate(req, signal);
      },
    },
    calls: () => n,
  };
}

const opts = { ...baseCtx, batchSize: 2 };

describe('runTranslationJob', () => {
  it('translates everything, writes checkpoints, cache and usage, and emits events', async () => {
    const stores = memoryStores();
    const events: JobEvent[] = [];
    const out = await runTranslationJob({
      ...opts, jobId: 'j1', segments: segs(5), provider: createMockProvider(), stores, onEvent: (e) => events.push(e),
    });
    expect(out.status).toBe('completed');
    expect(out.segments.every((s) => s.status === 'translated' && s.translatedBy === 'mock/mock-1')).toBe(true);
    expect(out.stats).toMatchObject({ total: 3, translated: 3, resumed: 0, cacheHits: 0 });
    expect(stores.checkpoints.listByJob('j1').map((c) => c.state)).toEqual(['done', 'done', 'done']);
    expect(stores.usageRows).toHaveLength(3);
    expect(events.filter((e) => e.type === 'batch.done')).toHaveLength(3);
    const progress = events.filter((e) => e.type === 'job.progress');
    expect(progress.at(-1)).toMatchObject({ done: 3, total: 3, fraction: 1 });
  });

  it('with failOnBatch=3 the job fails; rerun resumes calling the provider only for batches 3+', async () => {
    const stores = memoryStores();
    const input = segs(10); // 5 batches of 2

    const first = await runTranslationJob({
      ...opts, jobId: 'j', segments: input, provider: createMockProvider({ failOnBatch: 3 }), stores,
    });
    expect(first.status).toBe('failed');
    expect(first.error?.code).toBe('PROVIDER_UNAVAILABLE');
    expect(first.segments.filter((s) => s.status === 'translated')).toHaveLength(4);
    expect(stores.checkpoints.listByJob('j').map((c) => c.state).sort()).toEqual(['done', 'done', 'failed']);

    const { provider, calls } = counted(createMockProvider());
    const events: JobEvent[] = [];
    const second = await runTranslationJob({
      ...opts, jobId: 'j', segments: input, provider, stores, onEvent: (e) => events.push(e),
    });
    expect(second.status).toBe('completed');
    expect(calls()).toBe(3); // batches 3, 4, 5 only
    expect(second.stats).toMatchObject({ translated: 3, resumed: 2 });
    expect(second.segments.every((s) => s.status === 'translated')).toBe(true);
    const sources = events.filter((e) => e.type === 'batch.done').map((e) => (e.type === 'batch.done' ? e.source : ''));
    expect(sources).toEqual(['checkpoint', 'checkpoint', 'provider', 'provider', 'provider']);
    expect(stores.checkpoints.listByJob('j').find((c) => c.state === 'done' && c.attempts === 2)).toBeTruthy();
  });

  it('cache hit (different job, same content) does not call the provider', async () => {
    const stores = memoryStores();
    await runTranslationJob({ ...opts, jobId: 'a', segments: segs(4), provider: createMockProvider(), stores });
    const { provider, calls } = counted(createMockProvider());
    const out = await runTranslationJob({ ...opts, jobId: 'b', segments: segs(4), provider, stores });
    expect(calls()).toBe(0);
    expect(out.stats).toMatchObject({ translated: 0, cacheHits: 2, resumed: 0 });
    expect(out.segments[0]!.target).toBe('[pt-BR] Line 1 {x}');
    expect(stores.usageRows).toHaveLength(2); // only job a spent tokens
  });

  it('cache key depends on provider/model/prompt version', async () => {
    const stores = memoryStores();
    await runTranslationJob({ ...opts, jobId: 'a', segments: segs(2), provider: createMockProvider(), stores });
    const { provider, calls } = counted(createMockProvider());
    await runTranslationJob({ ...opts, jobId: 'b', segments: segs(2), provider, stores, promptVersion: 'translate.v2' });
    expect(calls()).toBe(1);
  });

  it('ignores a corrupted cache entry and retranslates', async () => {
    const stores = memoryStores();
    await runTranslationJob({ ...opts, jobId: 'a', segments: segs(2), provider: createMockProvider(), stores });
    // every cache read returns an entry whose ids do not match the batch
    const bad: TranslationStores = {
      ...stores,
      cache: { get: () => '{"items":[{"id":"zzz","target":"q"}],"model":"m"}', set: stores.cache.set },
    };
    const { provider, calls } = counted(createMockProvider());
    const out = await runTranslationJob({ ...opts, jobId: 'c', segments: segs(2), provider, stores: bad });
    expect(calls()).toBe(1);
    expect(out.status).toBe('completed');
  });

  it('aborts between batches with status cancelled and keeps finished batches', async () => {
    const stores = memoryStores();
    const ac = new AbortController();
    const out = await runTranslationJob({
      ...opts, jobId: 'x', segments: segs(6), provider: createMockProvider(), stores, signal: ac.signal,
      onEvent: (e) => { if (e.type === 'batch.done' && e.index === 0) ac.abort(); },
    });
    expect(out.status).toBe('cancelled');
    expect(out.error?.code).toBe('CANCELLED');
    expect(out.segments.filter((s) => s.status === 'translated')).toHaveLength(2);
    expect(stores.checkpoints.listByJob('x')).toHaveLength(1);
  });

  it('completes trivially when nothing is pending', async () => {
    const out = await runTranslationJob({
      ...opts, jobId: 'e', segments: [], provider: createMockProvider(), stores: memoryStores(),
    });
    expect(out).toMatchObject({ status: 'completed', stats: { total: 0 } });
  });
});

describe('storage adapter', () => {
  it('persists checkpoints, cache and usage in SQLite and resumes from them', async () => {
    const db = openDatabase(':memory:');
    try {
      const stores = createStorageStores(db);
      const input = segs(6);
      const first = await runTranslationJob({
        ...opts, jobId: 'sq', segments: input, provider: createMockProvider({ failOnBatch: 2 }), stores,
      });
      expect(first.status).toBe('failed');
      const { provider, calls } = counted(createMockProvider());
      const second = await runTranslationJob({ ...opts, jobId: 'sq', segments: input, provider, stores });
      expect(second.status).toBe('completed');
      expect(calls()).toBe(2);
      expect(stores.checkpoints.listByJob('sq').filter((c) => c.state === 'done')).toHaveLength(3);
      const usage = db.prepare('SELECT COUNT(*) AS n FROM usage WHERE job_id = ?').get('sq') as { n: number };
      expect(usage.n).toBe(3);
    } finally {
      db.close();
    }
  });
});
