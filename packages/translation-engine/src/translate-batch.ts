import type {
  Result,
  Segment,
  TranslationProvider,
  TranslationRequest,
  Usage,
} from '@babelforge/contracts';
import { buildRequest, type PlannedBatch, type RequestContext } from './batching.js';

export interface TranslatedItems {
  items: { id: string; target: string }[];
  usage?: Usage;
  model: string;
}

export function addUsage(a: Usage | undefined, b: Usage | undefined): Usage | undefined {
  if (!a) return b;
  if (!b) return a;
  const cost = a.costUsd === undefined && b.costUsd === undefined ? undefined : (a.costUsd ?? 0) + (b.costUsd ?? 0);
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...(cost === undefined ? {} : { costUsd: cost }),
  };
}

/** The providers already enforce this; the engine re-checks so a lax provider cannot corrupt a batch. */
export function checkItems(req: TranslationRequest, items: { id: string }[]): string | undefined {
  const expected = new Set(req.segments.map((s) => s.id));
  const seen = new Set<string>();
  for (const it of items) {
    if (!expected.has(it.id)) return `id extra: ${it.id}`;
    if (seen.has(it.id)) return `id duplicado: ${it.id}`;
    seen.add(it.id);
  }
  for (const id of expected) if (!seen.has(id)) return `id faltando: ${id}`;
  return undefined;
}

/**
 * Translates one batch. On PROVIDER_BAD_RESPONSE (format/ID errors) the batch is halved recursively
 * down to a single segment before giving up; any other error is returned as is.
 */
export async function translateBatch(
  provider: TranslationProvider,
  batch: Pick<PlannedBatch, 'batchId' | 'segments' | 'request'>,
  ctx: RequestContext,
  signal?: AbortSignal,
): Promise<Result<TranslatedItems>> {
  const res = await provider.translate(batch.request, signal);
  let error = res.ok ? undefined : res.error;
  if (res.ok) {
    const problem = checkItems(batch.request, res.value.items);
    if (!problem) {
      return {
        ok: true,
        value: {
          items: res.value.items,
          model: res.value.model,
          ...(res.value.usage ? { usage: res.value.usage } : {}),
        },
      };
    }
    error = { code: 'PROVIDER_BAD_RESPONSE', message: problem };
  }
  if (!error) throw new Error('unreachable');
  if (error.code !== 'PROVIDER_BAD_RESPONSE' || batch.segments.length <= 1) return { ok: false, error };

  const mid = Math.ceil(batch.segments.length / 2);
  const halves = [batch.segments.slice(0, mid), batch.segments.slice(mid)];
  const items: TranslatedItems['items'] = [];
  let usage: Usage | undefined;
  let model = '';
  for (const [i, segs] of halves.entries()) {
    if (signal?.aborted) return { ok: false, error: { code: 'CANCELLED', message: 'tradução cancelada' } };
    const batchId = `${batch.batchId}.${i}`;
    const part = await translateBatch(
      provider,
      { batchId, segments: segs, request: buildRequest(batchId, segs, ctx) },
      ctx,
      signal,
    );
    if (!part.ok) return part;
    items.push(...part.value.items);
    usage = addUsage(usage, part.value.usage);
    model = part.value.model;
  }
  return { ok: true, value: { items, model, ...(usage ? { usage } : {}) } };
}

/** Returns copies of `segments` with the targets applied: status `translated`, `translatedBy = providerId/model`. */
export function applyTargets(
  segments: readonly Segment[],
  items: readonly { id: string; target: string }[],
  translatedBy: string,
): Segment[] {
  const byId = new Map(items.map((i) => [i.id, i.target]));
  return segments.map((s) => {
    const target = byId.get(s.id);
    return target === undefined ? s : { ...s, target, status: 'translated', translatedBy };
  });
}
