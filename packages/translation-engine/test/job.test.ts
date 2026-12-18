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

describe('stabilization regressions', () => {
  it('resumes 760 one-line batches twice without paying again for a completed line', async () => {
    const stores = memoryStores();
    const cfg = { ...opts, batchSize: 1, jobId: 'large', segments: segs(760), stores };
    const ids: string[] = [];
    for (const stop of [250, 261, undefined]) {
      const mock = createMockProvider(stop ? { failOnBatch: stop } : {});
      const provider: TranslationProvider = {
        ...mock, info: mock.info,
        translate: async (req, signal) => {
          const response = await mock.translate(req, signal);
          if (response.ok) ids.push(req.segments[0]!.id);
          return response;
        },
      };
      const result = await runTranslationJob({ ...cfg, provider });
      expect(result.status).toBe(stop ? 'failed' : 'completed');
    }
    expect(ids.sort()).toEqual(cfg.segments.map((s) => s.id).sort());
    const replay = counted(createMockProvider());
    const final = await runTranslationJob({ ...cfg, provider: replay.provider });
    expect(final.stats.resumed).toBe(760);
    expect(replay.calls()).toBe(0);
  });

  it('does not restore an invalid checkpoint as completed', async () => {
    const stores = memoryStores();
    const segments = segs(1);
    stores.checkpoints.upsert({ jobId: 'again', batchId: 'old', attempts: 1, usage: null, state: 'done',
      result: [{ ...segments[0]!, target: 'invalid', status: 'blocked' }] });
    const base = counted(createMockProvider());
    const res = await runTranslationJob({ ...opts, jobId: 'again', segments, stores, groupRepeated: true, provider: base.provider });
    expect(res.segments[0]?.status).toBe('translated');
    expect(base.calls()).toBe(1);
  });

  it('considers target, style and context before restoring a translated item', async () => {
    const stores = memoryStores();
    const base = counted(createMockProvider());
    const cfg = { ...opts, jobId: 'context', segments: segs(1), stores, provider: base.provider };
    await runTranslationJob(cfg);
    await runTranslationJob({ ...cfg, targetLang: 'fr' });
    expect(base.calls()).toBe(2);
    await runTranslationJob({ ...cfg, styleGuide: 'Formal' });
    expect(base.calls()).toBe(3);
    await runTranslationJob({ ...cfg, segments: [{ ...cfg.segments[0]!, context: { file: 'different' } }] });
    expect(base.calls()).toBe(4);
  });

  it('reopens only rows affected by glossary changes and keeps reviewed edits across model switches', async () => {
    const stores = memoryStores();
    const base = counted(createMockProvider());
    const rows = segs(2);
    const cfg = { ...opts, batchSize: 1, jobId: 'rules', segments: rows, stores, provider: base.provider };
    const initial = await runTranslationJob(cfg);
    expect(base.calls()).toBe(2);
    const next = counted(createMockProvider());
    const provider = { ...next.provider, info: { ...next.provider.info, models: ['model-b'] } };
    const glossary = [{ term: 'Line 1', translation: 'Linha 1', kind: 'other' as const, caseSensitive: false }];
    const retried = await runTranslationJob({ ...cfg, provider, glossary });
    expect(next.calls()).toBe(1);
    expect(retried.segments[1]!.target).toBe(initial.segments[1]!.target);
    const edited = { ...initial.segments[0]!, target: 'Texto revisado {x}', status: 'reviewed' as const };
    const final = await runTranslationJob({ ...cfg, provider, glossary, segments: [edited, retried.segments[1]!] });
    expect(final.segments[0]).toEqual(edited);
    expect(next.calls()).toBe(1);
  });

  it('distinguishes a full checkpoint store from a provider outage', async () => {
    const stores = memoryStores();
    stores.checkpoints.upsert = () => { throw Object.assign(new Error('write'), { code: 'SQLITE_FULL' }); };
    const out = await runTranslationJob({ ...opts, jobId: 'full', segments: segs(1), stores, provider: createMockProvider() });
    expect(out.error?.code).toBe('STORAGE_FULL');
  });
});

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

  it('checks the budget before contacting the provider and preserves confirmed results on resume', async () => {
    const rows = segs(4);
    const base = counted(createMockProvider());
    const provider = { ...base.provider, estimateTokens: () => 100 };
    const stores = memoryStores();
    const small = await runTranslationJob({ ...opts, jobId: 'budget', segments: rows, provider, stores, tokenBudget: 1 });
    expect(small.error?.code).toBe('BUDGET_EXCEEDED');
    expect(base.calls()).toBe(0);
    const completed = await runTranslationJob({ ...opts, jobId: 'budget', segments: rows, provider, stores });
    expect(completed.status).toBe('completed');
    const count = base.calls();
    const afterInterruption = await runTranslationJob({ ...opts, jobId: 'budget', segments: rows, provider, stores, tokenBudget: 1 });
    expect(afterInterruption.segments).toEqual(completed.segments);
    expect(base.calls()).toBe(count);
  });

  it('runs two batches at a time and keeps the successful batch when the other throws', async () => {
    const base = createMockProvider({ latencyMs: 20 });
    let active = 0;
    let peak = 0;
    let calls = 0;
    const provider: TranslationProvider = {
      ...base,
      async translate(req, signal) {
        calls++;
        const fail = calls === 2;
        active++;
        peak = Math.max(peak, active);
        try {
          if (fail) throw new Error('temporary directory unexpectedly locked');
          return await base.translate(req, signal);
        } finally {
          active--;
        }
      },
    };
    const stores = memoryStores();
    const original = segs(8);
    const partial = await runTranslationJob({
      ...opts, concurrency: 2, jobId: 'parallel', segments: original, provider, stores,
    });
    expect(peak).toBe(2);
    expect(calls).toBe(2);
    expect(partial.status).toBe('failed');
    expect(partial.segments.filter((s) => s.status === 'translated')).toHaveLength(2);
    expect(stores.usageRows).toHaveLength(1);
    const resumed = counted(base);
    const result = await runTranslationJob({
      ...opts, concurrency: 2, jobId: 'retry', segments: partial.segments, provider: resumed.provider, stores,
    });
    expect(result.status).toBe('completed');
    expect(resumed.calls()).toBe(3);
  });

  it('processes 68,116 segments with a long book and retries only a deferred field', async () => {
    const count = 68_116;
    const input = segs(count);
    const book = 'Read this paragraph, {player}.\r\n\r\n'.repeat(1_400);
    input[0] = { ...input[0]!, source: book, protectedTokens: Array.from({ length: 1_400 }, () => ['{player}', '\r\n', '\r\n']).flat() };
    const base = createMockProvider();
    let poison = true;
    let furthest = 0;
    let persisted = 0;
    const provider: TranslationProvider = {
      ...base,
      async translate(req, signal) {
        for (const s of req.segments) {
          if (s.source.length > 2_500) throw new Error('oversized field reached provider');
          furthest = Math.max(furthest, Number.parseInt(s.id.split(':')[1]!, 10));
        }
        if (poison && req.segments.some((s) => s.id === 'f:2')) return {
          ok: false, error: { code: 'PROVIDER_BAD_RESPONSE', message: 'synthetic isolated malformed response' },
        };
        return base.translate(req, signal);
      },
    };
    const stores = memoryStores();
    const first = await runTranslationJob({
      ...baseCtx, batchSize: 40, maxBatchChars: 5_000, resilient: true, concurrency: 2, jobId: 'big', segments: input, provider, stores,
      persistProgress: async (segments) => { persisted = segments.filter((s) => s.status === 'translated').length; },
    });
    expect(furthest).toBe(count);
    expect(persisted).toBeGreaterThan(65_000);
    expect(first).toMatchObject({ status: 'partial', stats: { deferredSegments: 1 } });
    expect(first.segments[0]!.target.replaceAll('[pt-BR] ', '')).toBe(book);
    expect(first.segments.filter((s) => s.status !== 'translated').map((s) => s.id)).toEqual(['f:2']);

    poison = false;
    const retry = counted(provider);
    const resumed = await runTranslationJob({
      ...baseCtx, batchSize: 40, maxBatchChars: 5_000, resilient: true, jobId: 'big-retry',
      segments: first.segments, provider: retry.provider, stores,
    });
    expect(resumed.status).toBe('completed');
    expect(retry.calls()).toBe(1);
    expect(resumed.segments.every((s) => s.status === 'translated')).toBe(true);
  }, 20_000);

  it('reuses the completed pieces of a book after interruption', async () => {
    const base = createMockProvider();
    const input = [{ ...segs(1)[0]!, source: 'An ordinary paragraph.\n'.repeat(500), protectedTokens: Array(500).fill('\n') }];
    const seen: string[] = [];
    const provider: TranslationProvider = {
      ...base,
      async translate(req, signal) {
        const id = req.segments[0]!.id;
        seen.push(id);
        if (seen.length === 2) return { ok: false, error: { code: 'PROVIDER_TIMEOUT', message: 'test timeout' } };
        return base.translate(req, signal);
      },
    };
    const stores = memoryStores();
    const prior = await runTranslationJob({ ...baseCtx, maxBatchChars: 5_000, resilient: true, jobId: 'book', segments: input, provider, stores });
    expect(prior.status).toBe('partial');
    const retried = await runTranslationJob({ ...baseCtx, maxBatchChars: 5_000, resilient: true, jobId: 'book-retry', segments: input, provider, stores });
    expect(retried.status).toBe('completed');
    expect(seen.filter((id) => id.endsWith('#fragment:1'))).toHaveLength(1);
    expect(retried.segments[0]!.target.replaceAll('[pt-BR] ', '')).toBe(input[0]!.source);
  });

  it('keeps protected edge line breaks when assembling fresh and cached book fragments', async () => {
    const base = createMockProvider();
    const source = 'A sign\r\n' + 'An ordinary paragraph with words. '.repeat(120);
    const original = { ...segs(1)[0]!, source, protectedTokens: ['\r\n'] };
    const provider: TranslationProvider = {
      ...base,
      async translate(req) {
        const items = req.segments.map(({ id, source }) => ({
          id,
          target: source.includes('\r\n')
            ? source.replace('\r\n', ' ').toUpperCase() + '\r\n'
            : '  ' + source.toUpperCase() + '  ',
        }));
        return { ok: true, value: { batchId: req.batchId, items, model: 'mock-1' } };
      },
    };
    const stores = memoryStores();
    const job = { ...baseCtx, maxBatchChars: 256, segments: [original], provider, stores };
    const first = await runTranslationJob({ ...job, jobId: 'book-fresh' });
    const replay = counted(provider);
    const fragmentCache: TranslationStores = {
      ...stores,
      cache: {
        set: stores.cache.set,
        get: (key) => {
          const value = stores.cache.get(key);
          // A blocked book can have cached fragments even when its assembled result was never cached.
          if (value && JSON.parse(value).items[0].id.includes('#fragment:')) return value;
          return undefined;
        },
      },
    };
    const second = await runTranslationJob({ ...job, jobId: 'book-cached', provider: replay.provider, stores: fragmentCache });
    expect(first.status).toBe('completed');
    expect(first.segments[0]!.target.match(/\r\n/g)).toEqual(['\r\n']);
    expect(first.segments[0]!.target.trim().replace('\r\n', '')).toBe(source.replace('\r\n', ' ').toUpperCase().trim());
    expect(second.segments[0]!.target).toBe(first.segments[0]!.target);
    expect(replay.calls()).toBe(0);
  });

  it('stops sending batches when the provider repeatedly times out without producing anything', async () => {
    const base = createMockProvider();
    let requests = 0;
    const provider: TranslationProvider = {
      ...base,
      async translate() {
        requests++;
        return { ok: false, error: { code: 'PROVIDER_TIMEOUT', message: 'offline' } };
      },
    };
    const result = await runTranslationJob({
      ...baseCtx, batchSize: 1, resilient: true, jobId: 'outage', segments: segs(1_000), provider, stores: memoryStores(),
    });
    expect(result).toMatchObject({ status: 'failed', error: { code: 'PROVIDER_TIMEOUT' } });
    expect(requests).toBe(3);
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
  it('does not automatically bisect or retry a paid call without a receipt', async () => {
    const db = openDatabase(':memory:');
    try {
      const stores = createStorageStores(db);
      const mock = createMockProvider();
      const base = counted({
        ...mock, info: { ...mock.info, kind: 'cli-agent' },
        async translate() { return { ok: false, error: { code: 'PROVIDER_TIMEOUT', message: 'timeout' } }; },
      });
      const result = await runTranslationJob({ ...opts, stores, jobId: 'ambiguous', segments: segs(40), resilient: true, provider: base.provider });
      expect(result.error?.code).toBe('USAGE_UNCERTAIN');
      expect(base.calls()).toBe(1);
      expect(db.prepare('SELECT task, state FROM usage_reservations').all()).toEqual([{ task: 'translate', state: 'pending' }]);
    } finally { db.close(); }
  });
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

describe('repeated localization lines', () => {
  it('translates once for the same role, preserving ids, checkpoints, scope and constraints', async () => {
    const stores = memoryStores();
    const events: JobEvent[] = [];
    const segments = segs(7).map((s, i) => ({ ...s, source: 'Hello {x}', context: {
      ...s.context, key: 'Menu' + i + (i === 3 ? '/Other#0' : '/Label#0'),
      scene: i === 4 ? 'Different' : 'Shared',
      speaker: i === 5 ? 'Another' : 'One',
    } }));
    const { provider, calls } = counted(createMockProvider());
    const settings = { ...opts, jobId: 'repeats', groupRepeated: true, segments, stores, provider, ids: segments.slice(0, 6).map(s => s.id) };
    const result = await runTranslationJob({ ...settings, onEvent: e => events.push(e) });
    expect(calls()).toBe(2);
    expect(result.segments.map(s => s.id)).toEqual(segments.map(s => s.id));
    expect(result.segments.slice(0, 6).every(s => s.status === 'translated')).toBe(true);
    expect(result.segments.map(s => s.context)).toEqual(segments.map(s => s.context));
    expect(result.segments.at(-1)?.status).toBe('untranslated');
    expect(events.filter(e => e.type === 'translation.progress').at(-1)).toMatchObject({ ready: 6, total: 7 });
    const resumed = await runTranslationJob(settings);
    expect(resumed.segments).toEqual(result.segments);
    expect(calls()).toBe(2);
  });
});
