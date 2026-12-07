import { createHash } from 'node:crypto';
import {
  TranslationResponseSchema,
  type BfError,
  type Segment,
  type TranslationProvider,
  type TranslationRequest,
  type Usage,
  type ValidationIssue,
} from '@babelforge/contracts';
import { planBatches, type PlanOptions, type PlannedBatch } from './batching.js';
import { correctBatch, type CorrectionOptions } from './correction.js';
import type { JobEvent, TranslationStores } from './stores.js';
import { addUsage, applyTargets, checkItems, translateBatch } from './translate-batch.js';

/** Version of the prompt the provider sends; part of the cache key. */
export const DEFAULT_PROMPT_VERSION = 'translate.v1';

export interface RunTranslationJobOptions extends PlanOptions {
  jobId: string;
  segments: readonly Segment[];
  provider: TranslationProvider;
  stores: TranslationStores;
  signal?: AbortSignal;
  onEvent?: (event: JobEvent) => void;
  /** When set, translated segments are validated and `error`s go through the bounded correction loop. */
  validation?: CorrectionOptions;
  promptVersion?: string;
  now?: () => string;
}

export interface JobStats {
  total: number;
  /** Batches translated by the provider in this run. */
  translated: number;
  /** Batches skipped because a done checkpoint (with cached result) already existed. */
  resumed: number;
  cacheHits: number;
  /** Segments left `blocked` after the correction retries were exhausted. */
  blocked: number;
  /** Correction re-prompt calls made to the provider. */
  corrections: number;
  usage?: Usage;
}

export interface JobOutcome {
  status: 'completed' | 'failed' | 'cancelled';
  error?: BfError;
  /** Input segments with the targets of every batch finished so far applied. */
  segments: Segment[];
  stats: JobStats;
}

/** sha256(providerId + model + promptVersion + payload); batchId is excluded so the key is content-addressed. */
export function cacheKey(provider: TranslationProvider, promptVersion: string, req: TranslationRequest): string {
  const payload = JSON.stringify({
    sourceLang: req.sourceLang,
    targetLang: req.targetLang,
    segments: req.segments,
    glossary: req.glossary,
    characters: req.characters,
    styleGuide: req.styleGuide ?? null,
    previousTranslations: req.previousTranslations ?? null,
  });
  const model = provider.info.models?.[0] ?? '';
  return createHash('sha256')
    .update([provider.info.id, model, promptVersion, payload].join('\u0000'))
    .digest('hex');
}

interface CachedBatch {
  items: { id: string; target: string }[];
  model: string;
}

function readCache(raw: string | undefined, batch: PlannedBatch): CachedBatch | undefined {
  if (raw === undefined) return undefined;
  try {
    const parsed = TranslationResponseSchema.safeParse({ batchId: batch.batchId, ...(JSON.parse(raw) as object) });
    if (!parsed.success || checkItems(batch.request, parsed.data.items)) return undefined;
    return { items: parsed.data.items, model: parsed.data.model };
  } catch {
    return undefined;
  }
}

/**
 * Translates all pending segments batch by batch (sequentially). Each finished batch writes a checkpoint and a
 * response-cache entry; re-running the same job resumes without calling the provider for finished batches.
 * AbortSignal is honoured between batches (and forwarded to the provider).
 */
export async function runTranslationJob(opts: RunTranslationJobOptions): Promise<JobOutcome> {
  const { jobId, provider, stores, signal, onEvent } = opts;
  const promptVersion = opts.promptVersion ?? DEFAULT_PROMPT_VERSION;
  const now = opts.now ?? (() => new Date().toISOString());
  const batches = planBatches(opts.segments, opts);
  const done = new Map(stores.checkpoints.listByJob(jobId).filter((c) => c.state === 'done').map((c) => [c.batchId, c]));
  const attempts = new Map(stores.checkpoints.listByJob(jobId).map((c) => [c.batchId, c.attempts]));

  const translatedById = new Map<string, Segment>();
  const stats: JobStats = { total: batches.length, translated: 0, resumed: 0, cacheHits: 0, blocked: 0, corrections: 0 };
  const outcome = (status: JobOutcome['status'], error?: BfError): JobOutcome => ({
    status,
    ...(error ? { error } : {}),
    segments: opts.segments.map((s) => translatedById.get(s.id) ?? s),
    stats,
  });
  const progress = (finished: number): void =>
    onEvent?.({ type: 'job.progress', jobId, done: finished, total: batches.length, fraction: batches.length ? finished / batches.length : 1 });

  let finished = 0;
  for (const batch of batches) {
    if (signal?.aborted) return outcome('cancelled', { code: 'CANCELLED', message: 'job cancelado' });

    const key = cacheKey(provider, promptVersion, batch.request);
    const cached = readCache(stores.cache.get(key), batch);
    const checkpoint = done.get(batch.batchId);

    let items: CachedBatch['items'];
    let model: string;
    let source: 'provider' | 'cache' | 'checkpoint';
    let usage: Usage | undefined;
    let issuesById: Map<string, ValidationIssue[]> | undefined;
    let blockedIds: ReadonlySet<string> = new Set();

    if (cached) {
      ({ items, model } = cached);
      if (checkpoint) {
        source = 'checkpoint';
        stats.resumed += 1;
      } else {
        source = 'cache';
        stats.cacheHits += 1;
      }
    } else {
      const res = await translateBatch(provider, batch, opts, signal);
      const tries = (attempts.get(batch.batchId) ?? 0) + 1;
      if (!res.ok) {
        stores.checkpoints.upsert({ jobId, batchId: batch.batchId, state: 'failed', attempts: tries, usage: null });
        return outcome(res.error.code === 'CANCELLED' ? 'cancelled' : 'failed', res.error);
      }
      ({ items, model } = res.value);
      usage = res.value.usage;
      if (opts.validation) {
        const fixed = await correctBatch(
          provider, batch.batchId, batch.segments, items, opts, opts.validation, signal,
          (p) => onEvent?.({ type: 'correction.progress', jobId, ...p }),
        );
        if (!fixed.ok) {
          stores.checkpoints.upsert({ jobId, batchId: batch.batchId, state: 'failed', attempts: tries, usage: null });
          return outcome(fixed.error.code === 'CANCELLED' ? 'cancelled' : 'failed', fixed.error);
        }
        items = fixed.value.items;
        issuesById = fixed.value.issues;
        blockedIds = fixed.value.blockedIds;
        stats.corrections += fixed.value.attempts;
        usage = addUsage(usage, fixed.value.usage);
      }
      source = 'provider';
      stats.translated += 1;
      // Batches with blocked segments are not cached, so a re-run tries to correct them again.
      if (blockedIds.size === 0) stores.cache.set(key, JSON.stringify({ items, model, ...(usage ? { usage } : {}) }));
      if (usage) {
        stores.usage.add({ jobId, provider: provider.info.id, model, at: now(), ...usage });
        const total = addUsage(stats.usage, usage);
        if (total) stats.usage = total;
      }
      stores.checkpoints.upsert({ jobId, batchId: batch.batchId, state: 'done', attempts: tries, usage: usage ?? null });
    }

    const applied = applyTargets(batch.segments, items, `${provider.info.id}/${model}`).map((s) => {
      const issues = issuesById?.get(s.id);
      const blocked = blockedIds.has(s.id);
      if (blocked) stats.blocked += 1;
      return {
        ...s,
        ...(blocked ? { status: 'blocked' as const } : {}),
        ...(issues?.length ? { issues } : {}),
      };
    });
    for (const s of applied) translatedById.set(s.id, s);
    finished += 1;
    onEvent?.({
      type: 'batch.done',
      jobId,
      batchId: batch.batchId,
      index: batch.index,
      total: batches.length,
      source,
      segments: applied,
      ...(usage ? { usage } : {}),
    });
    progress(finished);
  }
  return outcome('completed');
}
