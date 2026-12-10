import type { TranslationProvider, ValidationContext, ValidationRule } from '@babelforge/contracts';
import { createMockProvider } from '@babelforge/provider-mock';
import { describe, expect, it } from 'vitest';
import { runTranslationJob, type CheckpointRecord, type JobEvent, type TranslationStores } from '../src/index.js';
import { baseCtx, segs } from './helpers.js';

type Req = Parameters<TranslationProvider['translate']>[0];

const vctx: ValidationContext = {
  project: {} as ValidationContext['project'],
  glossary: [],
  characters: [],
  targetEncoding: 'utf-8',
};

function memoryStores(): TranslationStores {
  const cps = new Map<string, CheckpointRecord>();
  const cache = new Map<string, string>();
  return {
    checkpoints: {
      upsert: (cp) => void cps.set(`${cp.jobId}/${cp.batchId}`, cp),
      listByJob: (jobId) => [...cps.values()].filter((c) => c.jobId === jobId),
    },
    cache: { get: (k) => cache.get(k), set: (k, v) => void cache.set(k, v) },
    usage: { add: () => undefined },
  };
}

/** Wraps a provider, recording every request (so its length is the call count). */
function spy(inner: TranslationProvider, mutate?: (req: Req, items: { id: string; target: string }[]) => void) {
  const requests: Req[] = [];
  const provider: TranslationProvider = {
    ...inner,
    info: inner.info,
    translate: async (req, signal) => {
      requests.push(req);
      const res = await inner.translate(req, signal);
      if (res.ok) mutate?.(req, res.value.items);
      return res;
    },
  };
  return { provider, requests };
}

const base = { ...baseCtx, batchSize: 10 };

describe('correction loop', () => {
  it('fixes an error segment on the 1st retry, re-prompting only the failing segment', async () => {
    // First translation of f:2 drops the protected token; the correction request (has `correction`) is clean.
    const { provider, requests } = spy(createMockProvider(), (req, items) => {
      for (const it of items) {
        const s = req.segments.find((x) => x.id === it.id);
        if (it.id === 'f:2' && !s?.correction) it.target = it.target.replace('{x}', '');
      }
    });
    const events: JobEvent[] = [];
    const out = await runTranslationJob({
      ...base, jobId: 'j', segments: segs(3), provider, stores: memoryStores(),
      validation: { context: vctx }, onEvent: (e) => events.push(e),
    });
    expect(out.status).toBe('completed');
    expect(requests).toHaveLength(2);
    expect(requests[1]?.segments.map((s) => s.id)).toEqual(['f:2']);
    expect(requests[1]?.segments[0]?.correction?.previousAttempt).toBe('[pt-BR] Line 2 ');
    expect(requests[1]?.segments[0]?.correction?.issues.length).toBeGreaterThan(0);
    expect(out.segments.every((s) => s.status === 'translated')).toBe(true);
    expect(out.segments[1]?.target).toBe('[pt-BR] Line 2 {x}');
    expect(out.stats).toMatchObject({ blocked: 0, corrections: 1 });
    expect(events.filter((e) => e.type === 'correction.progress')).toEqual([
      expect.objectContaining({ attempt: 1, maxRetries: 2, pending: 1 }),
    ]);
  });

  it('exhausts maxRetries and marks the segment blocked with its issues (1 + 2 calls, never more)', async () => {
    const { provider, requests } = spy(createMockProvider({ tamper: { removeTokenFromId: 'f:2' } }));
    const out = await runTranslationJob({
      ...base, jobId: 'j', segments: segs(3), provider, stores: memoryStores(), validation: { context: vctx },
    });
    expect(out.status).toBe('completed');
    expect(requests).toHaveLength(3);
    expect(out.segments.map((s) => s.status)).toEqual(['translated', 'blocked', 'translated']);
    const blocked = out.segments[1];
    expect(blocked?.issues?.some((i) => i.severity === 'error' && i.rule === 'protected-tokens')).toBe(true);
    expect(out.stats).toMatchObject({ blocked: 1, corrections: 2 });
  });

  it('retries only the blocked segment and removes the old error', async () => {
    const stores = memoryStores();
    const first = await runTranslationJob({
      ...base, jobId: 'first', segments: segs(3), stores,
      provider: createMockProvider({ tamper: { removeTokenFromId: 'f:2' } }),
      validation: { context: vctx, maxRetries: 0 },
    });
    const { provider, requests } = spy(createMockProvider());
    const retried = await runTranslationJob({
      ...base, jobId: 'retry', segments: first.segments, stores, provider,
      validation: { context: vctx },
    });

    expect(requests.map((request) => request.segments.map((segment) => segment.id))).toEqual([['f:2']]);
    expect(retried.segments[0]).toEqual(first.segments[0]);
    expect(retried.segments[1]).toMatchObject({ status: 'translated', target: '[pt-BR] Line 2 {x}' });
    expect(retried.segments[1]?.issues?.some((issue) => issue.severity === 'error')).toBeFalsy();
  });

  it('honours a custom maxRetries (0 = no re-prompt)', async () => {
    const { provider, requests } = spy(createMockProvider({ tamper: { removeTokenFromId: 'f:1' } }));
    const out = await runTranslationJob({
      ...base, jobId: 'j', segments: segs(1), provider, stores: memoryStores(),
      validation: { context: vctx, maxRetries: 0 },
    });
    expect(requests).toHaveLength(1);
    expect(out.segments[0]?.status).toBe('blocked');
  });

  it('does not re-prompt for warnings, but keeps them on the segment', async () => {
    const warnRule: ValidationRule = {
      id: 'whitespace',
      appliesTo: () => true,
      check: (s) => [{ rule: 'whitespace', severity: 'warning', message: 'aviso', segmentId: s.id }],
    };
    const { provider, requests } = spy(createMockProvider());
    const out = await runTranslationJob({
      ...base, jobId: 'j', segments: segs(2), provider, stores: memoryStores(),
      validation: { context: vctx, rules: [warnRule] },
    });
    expect(requests).toHaveLength(1);
    expect(out.segments.every((s) => s.status === 'translated' && s.issues?.[0]?.severity === 'warning')).toBe(true);
    expect(out.stats).toMatchObject({ blocked: 0, corrections: 0 });
  });
});
