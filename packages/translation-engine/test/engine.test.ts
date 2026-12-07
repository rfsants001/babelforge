import type { Result, TranslationProvider, TranslationRequest, TranslationResponse } from '@babelforge/contracts';
import { createMockProvider } from '@babelforge/provider-mock';
import { describe, expect, it } from 'vitest';
import { applyTargets, planBatches, translateBatch } from '../src/index.js';
import { baseCtx, seg, segs } from './helpers.js';

describe('planBatches', () => {
  it('uses batch size 40 by default and only plans untranslated|stale', () => {
    const all = [
      ...segs(85),
      seg(100, { status: 'translated' }),
      seg(101, { status: 'reviewed' }),
      seg(102, { status: 'blocked' }),
      seg(103, { status: 'stale' }),
    ];
    const batches = planBatches(all, baseCtx);
    expect(batches.map((b) => b.segments.length)).toEqual([40, 40, 6]);
    expect(batches[2]!.segments.at(-1)!.id).toBe('f:103');
    expect(new Set(batches.map((b) => b.batchId)).size).toBe(3);
    expect(batches[0]!.request.batchId).toBe(batches[0]!.batchId);
  });

  it('is deterministic and honours batchSize and requested ids', () => {
    const a = planBatches(segs(5), { ...baseCtx, batchSize: 2 });
    const b = planBatches(segs(5), { ...baseCtx, batchSize: 2 });
    expect(a.map((x) => x.batchId)).toEqual(b.map((x) => x.batchId));
    expect(a).toHaveLength(3);
    const only = planBatches([...segs(3), seg(9, { status: 'translated' })], { ...baseCtx, ids: ['f:2', 'f:9'] });
    expect(only[0]!.segments.map((s) => s.id)).toEqual(['f:2', 'f:9']);
    expect(() => planBatches([], { ...baseCtx, batchSize: 0 })).toThrow();
  });

  it('filters glossary to terms present in the batch and characters to its speakers', () => {
    const glossary = [
      { term: 'Aria', translation: 'Aria', caseSensitive: true, kind: 'name' as const },
      { term: 'moon', translation: 'lua', caseSensitive: false, kind: 'other' as const },
      { term: 'Dragon', caseSensitive: true, kind: 'name' as const },
    ];
    const characters = [
      { id: 'c1', name: 'Aria', aliases: ['Ari'], gender: 'f' as const },
      { id: 'c2', name: 'Bruno', aliases: [] },
    ];
    const batches = planBatches(
      [
        seg(1, { source: 'The MOON rises', context: { file: 'f', speaker: 'ari' } }),
        seg(2, { source: 'aria is here' }),
        seg(3, { source: 'A dragon', context: { file: 'f', speaker: 'Bruno' } }),
      ],
      { ...baseCtx, glossary, characters, batchSize: 2 },
    );
    expect(batches[0]!.request.glossary.map((g) => g.term)).toEqual(['moon']);
    expect(batches[0]!.request.characters.map((c) => c.id)).toEqual(['c1']);
    expect(batches[1]!.request.glossary).toEqual([]);
    expect(batches[1]!.request.characters.map((c) => c.id)).toEqual(['c2']);
  });
});

/** Provider that answers badly for batches with more than `maxOk` segments (or for a poison id). */
function pickyProvider(maxOk: number, poisonId?: string) {
  const sizes: number[] = [];
  const inner = createMockProvider();
  const provider: TranslationProvider = {
    ...inner,
    info: inner.info,
    async translate(req: TranslationRequest, signal?: AbortSignal): Promise<Result<TranslationResponse>> {
      sizes.push(req.segments.length);
      if (req.segments.length > maxOk || req.segments.some((s) => s.id === poisonId)) {
        return { ok: false, error: { code: 'PROVIDER_BAD_RESPONSE', message: 'ids faltando' } };
      }
      return inner.translate(req, signal);
    },
  };
  return { provider, sizes };
}

describe('translateBatch', () => {
  it('applies targets as translated with translatedBy provider/model', async () => {
    const [batch] = planBatches(segs(3), baseCtx);
    const provider = createMockProvider();
    const res = await translateBatch(provider, batch!, baseCtx);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const out = applyTargets(batch!.segments, res.value.items, `${provider.info.id}/${res.value.model}`);
    expect(out.map((s) => s.status)).toEqual(['translated', 'translated', 'translated']);
    expect(out[0]).toMatchObject({ target: '[pt-BR] Line 1 {x}', translatedBy: 'mock/mock-1' });
    expect(res.value.usage?.inputTokens).toBeGreaterThan(0);
  });

  it('bisects on bad responses down to what the provider accepts and merges items and usage', async () => {
    const [batch] = planBatches(segs(8), { ...baseCtx, batchSize: 8 });
    const { provider, sizes } = pickyProvider(2);
    const res = await translateBatch(provider, batch!, baseCtx);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.items.map((i) => i.id)).toEqual(segs(8).map((s) => s.id));
    expect(sizes).toEqual([8, 4, 2, 2, 4, 2, 2]);
    expect(res.value.usage!.inputTokens).toBeGreaterThan(0);
  });

  it('fails only once a single segment still cannot be parsed', async () => {
    const [batch] = planBatches(segs(4), { ...baseCtx, batchSize: 4 });
    const { provider, sizes } = pickyProvider(10, 'f:3');
    const res = await translateBatch(provider, batch!, baseCtx);
    expect(res).toMatchObject({ ok: false, error: { code: 'PROVIDER_BAD_RESPONSE' } });
    expect(sizes.at(-1)).toBe(1);
  });

  it('treats a provider that returns wrong ids as a bad response', async () => {
    const [batch] = planBatches(segs(2), { ...baseCtx, batchSize: 2 });
    const inner = createMockProvider();
    let first = true;
    const lax: TranslationProvider = {
      ...inner,
      info: inner.info,
      async translate(req, signal) {
        const res = await inner.translate(req, signal);
        if (first && res.ok) {
          first = false;
          return { ok: true, value: { ...res.value, items: res.value.items.slice(0, 1) } };
        }
        return res;
      },
    };
    const res = await translateBatch(lax, batch!, baseCtx);
    expect(res.ok).toBe(true);
  });

  it('does not bisect other errors', async () => {
    const [batch] = planBatches(segs(4), { ...baseCtx, batchSize: 4 });
    const provider = createMockProvider({ failOnBatch: 1 });
    const res = await translateBatch(provider, batch!, baseCtx);
    expect(res).toMatchObject({ ok: false, error: { code: 'PROVIDER_UNAVAILABLE' } });
  });
});
