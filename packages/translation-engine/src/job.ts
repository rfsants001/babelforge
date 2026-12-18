import { createHash } from 'node:crypto';
import {
  storageError,
  TranslationResponseSchema,
  type BfError,
  type Segment,
  type TranslationProvider,
  type TranslationRequest,
  type Usage,
  type Result,
  type ValidationIssue,
} from '@babelforge/contracts';
import { normalizeFragmentTarget, splitText } from './fragments.js';
import { buildRequest, planBatches, type PlanOptions, type PlannedBatch } from './batching.js';
import { correctBatch, type CorrectionOptions } from './correction.js';
import type { JobEvent, TranslationStores } from './stores.js';
import { addUsage, applyTargets, checkItems, translateBatch } from './translate-batch.js';

/** Version of the prompt the provider sends; part of the cache key. */
export const DEFAULT_PROMPT_VERSION = 'translate.v1';
const MAX_ISOLATION_REQUESTS = 13;
const MAX_TIMEOUTS_PER_BATCH = 3;
const MAX_BATCHES_WITHOUT_PROGRESS = 3;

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
  /** Maximum number of requests in flight. Callers opt in for providers that can run in parallel. */
  concurrency?: number;
  tokenBudget?: number;
  /** Defer a batch-local failure and keep working through the rest of the queue. */
  resilient?: boolean;
  /** Persist a translation snapshot periodically, without blocking an individual provider call. */
  persistProgress?: (segments: Segment[]) => Promise<void>;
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
  deferredSegments: number;
  usage?: Usage;
}

export interface JobOutcome {
  status: 'completed' | 'partial' | 'failed' | 'cancelled';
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
 * Translates pending segments in bounded groups. Each finished batch writes a checkpoint and a
 * response-cache entry; re-running the same job resumes without calling the provider for finished batches.
 * AbortSignal is honoured between batches (and forwarded to the provider).
 */
export async function runTranslationJob(opts: RunTranslationJobOptions): Promise<JobOutcome> {
  const { jobId, stores, signal, onEvent } = opts;
  const original = opts.provider;
  let remaining = opts.tokenBudget;
  const provider: TranslationProvider = {
    ...original,
    async translate(request, abort) {
      const estimate = Math.max(1, Math.ceil(original.estimateTokens?.(request) ?? JSON.stringify(request).length / 4))
        + request.segments.reduce((n, segment) => n + Math.ceil(segment.source.length / 3) + 16, 0);
      if (remaining !== undefined && estimate > remaining) {
        return { ok: false, error: { code: 'BUDGET_EXCEEDED', message: 'orçamento insuficiente para o próximo lote' } };
      }
      const task = request.segments.some(s => s.correction) ? 'correction' as const
        : /#fragment:\d+$/.test(request.batchId) ? 'fragment' as const : 'translate' as const;
      const reservation = stores.usage.reserve?.(jobId, estimate, task);
      if (reservation === null) return { ok: false, error: { code: 'BUDGET_EXCEEDED', message: 'Project budget exhausted' } };
      if (remaining !== undefined) remaining -= estimate;
      const result = await original.translate(request, abort);
      if (!result.ok && reservation && original.info.kind !== 'mock') {
        if (result.error.code === 'PROVIDER_TIMEOUT' || result.error.code === 'PROVIDER_UNAVAILABLE') {
          // No receipt. Keep this reservation pending and do not split or silently retry a paid request.
          return { ok: false, error: { code: 'USAGE_UNCERTAIN', message: 'No provider receipt. Confirm before retrying.' } };
        }
        if (result.error.code === 'CANCELLED') return result;
        if (['PROVIDER_LOGIN_REQUIRED', 'PROVIDER_MODEL_MISSING', 'PROVIDER_RATE_LIMIT', 'TEMP_WORKSPACE_UNAVAILABLE'].includes(result.error.code)) {
          stores.usage.settle?.(jobId, reservation, null);
          return result;
        }
      }
      if (result.ok && result.value.usage) {
        const usage = result.value.usage;
        if (remaining !== undefined) remaining += estimate - usage.inputTokens - usage.outputTokens;
        const row = { jobId, task, provider: original.info.id, model: result.value.model, at: now(), ...usage };
        if (reservation && stores.usage.settle) stores.usage.settle(jobId, reservation, row);
        else stores.usage.add(row);
        stats.usage = addUsage(stats.usage, usage)!;
        onEvent?.({ type: 'provider.usage', jobId, usage });
      } else if (reservation) {
        // When the provider omits counts, keep the estimate out of measured totals.
        stores.usage.settle?.(jobId, reservation, !result.ok && result.error.code === 'PROVIDER_RATE_LIMIT' ? null : undefined);
      }
      return result;
    },
  };
  const promptVersion = opts.promptVersion ?? DEFAULT_PROMPT_VERSION;
  const now = opts.now ?? (() => new Date().toISOString());
  const records = stores.checkpoints.listByJob(jobId);
  const done = new Map(records.filter((c) => c.state === 'done').map((c) => [c.batchId, c]));
  const attempts = new Map(records.map((c) => [c.batchId, c.attempts]));
  const identity = (segment: Segment): string => createHash('sha256')
    .update(JSON.stringify([promptVersion, segment.tokenProfile, buildRequest('', [segment], opts)]))
    .digest('hex');
  const restored = new Map<string, { saved: Segment; identity: string | undefined }>();
  for (const record of done.values()) {
    for (const saved of record.result ?? []) {
      if ((saved.status === 'translated' || saved.status === 'reviewed') && saved.target.trim()
        && !saved.issues?.some(issue => issue.severity === 'error')) {
        restored.set(saved.id, { saved, identity: record.identities?.[saved.id] });
      }
    }
  }
  const translatedById = new Map<string, Segment>();
  const originalSegments = opts.segments.map((segment) => {
    const prior = restored.get(segment.id);
    if (prior && prior.saved.sourceHash === segment.sourceHash && prior.saved.source === segment.source
      && (segment.status === 'untranslated' || segment.status === 'stale' || segment.status === 'blocked')
      && (prior.identity ? prior.identity === identity(segment) :
        segment.status === 'untranslated' && JSON.stringify(prior.saved.context) === JSON.stringify(segment.context))) {
      // A legacy result has no language/style proof. Preserve it for review, never auto-send or silently release it.
      const recovered: Segment = { ...prior.saved, context: segment.context, ...(!prior.identity ? { status: 'draft' as const } : {}) };
      translatedById.set(segment.id, recovered);
      return recovered;
    }
    return segment;
  });
  const repeated = new Map<string, Segment[]>();
  const inputs = opts.groupRepeated ? opts.segments.filter(s => !translatedById.has(s.id)) : opts.segments;
  const batches = planBatches(inputs, opts, repeated);
  const concurrency = opts.concurrency ?? 1;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 4) {
    throw new RangeError('concurrency must be an integer between 1 and 4');
  }

  const stats: JobStats = { total: batches.length, translated: 0, resumed: 0, cacheHits: 0, blocked: 0, corrections: 0, deferredSegments: 0 };
  const outcome = (status: JobOutcome['status'], error?: BfError): JobOutcome => ({
    status,
    ...(error ? { error } : {}),
    segments: opts.segments.map((s) => translatedById.get(s.id) ?? s),
    stats,
  });
  const isReady = (s: Segment): boolean => s.status === 'translated' || s.status === 'reviewed';
  let ready = originalSegments.filter(isReady).length;
  const total = opts.segments.filter((segment) => segment.status !== 'orphaned').length;
  const progress = (finished: number): void => {
    onEvent?.({ type: 'job.progress', jobId, done: finished, total: batches.length, fraction: batches.length ? finished / batches.length : 1 });
    onEvent?.({ type: 'translation.progress', jobId, ready, total, deferred: stats.deferredSegments });
  };

  const fragmentLimit = opts.maxBatchChars ? Math.floor(opts.maxBatchChars / 2) : undefined;
  async function translateFragments(batch: PlannedBatch, segment: Segment, limit: number): Promise<Result<CachedBatch>> {
    const parts = splitText(segment, limit);
    const target: string[] = [];
    let model = provider.info.models?.[0] ?? provider.info.id;
    for (const part of parts) {
      if (signal?.aborted) return { ok: false, error: { code: 'CANCELLED', message: 'tradução cancelada' } };
      if (!part.segment) {
        target.push(part.before);
        continue;
      }
      const fragment = part.segment;
      const batchId = fragment.id;
      const request = buildRequest(batchId, [fragment], opts);
      const work = { batchId, index: batch.index, segments: [fragment], request };
      const key = cacheKey(provider, promptVersion, request);
      let reply = readCache(stores.cache.get(key, jobId), work);
      let piece = reply && normalizeFragmentTarget(fragment, reply.items[0]!.target);
      if (!reply || piece === undefined) {
        const result = await translateBatch(provider, work, opts, signal);
        if (!result.ok) return result;

        let items = result.value.items.map((item) => ({
          ...item,
          target: normalizeFragmentTarget(fragment, item.target) ?? item.target,
        }));
        if (opts.validation) {
          const fixed = await correctBatch(provider, batchId, [fragment], items, opts,
            { ...opts.validation, maxRetries: Math.min(1, opts.validation.maxRetries ?? 1) }, signal);
          if (!fixed.ok) return fixed;

          if (fixed.value.blockedIds.size) {
            return { ok: false, error: { code: 'PROVIDER_BAD_RESPONSE', message: 'validação falhou em trecho longo' } };
          }
          items = fixed.value.items;
        }
        const item = items[0];
        piece = item && normalizeFragmentTarget(fragment, item.target);
        if (piece === undefined) {
          return { ok: false, error: { code: 'PROVIDER_BAD_RESPONSE', message: 'marcadores inválidos em trecho longo' } };
        }
        reply = { items: [{ id: fragment.id, target: piece }], model: result.value.model };
        stores.cache.set(key, JSON.stringify(reply), jobId);
      }
      model = reply.model;
      target.push(part.before, piece, part.after);
    }
    return { ok: true, value: { items: [{ id: segment.id, target: target.join('') }], model } };
  }

  const runBatch = async (batch: PlannedBatch): Promise<BfError | undefined> => {
    const recovered = batch.segments.filter((segment) => translatedById.has(segment.id));
    if (recovered.length === batch.segments.length) {
      stats.resumed += 1;
      onEvent?.({ type: 'batch.done', jobId, batchId: batch.batchId, index: batch.index, total: batches.length,
        source: 'checkpoint', segments: recovered.map((segment) => translatedById.get(segment.id)!) });
      return undefined;
    }
    if (recovered.length) {
      const segments = batch.segments.filter((segment) => !translatedById.has(segment.id));
      const batchId = batch.batchId + '.remaining';
      batch = { ...batch, batchId, segments, request: buildRequest(batchId, segments, opts) };
    }
    const key = cacheKey(provider, promptVersion, batch.request);
    const cached = readCache(stores.cache.get(key, jobId), batch);
    const checkpoint = done.get(batch.batchId);

    let items: CachedBatch['items'];
    let model: string;
    let source: 'provider' | 'cache' | 'checkpoint';
    let usage: Usage | undefined;
    let tries = attempts.get(batch.batchId) ?? 0;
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
      const [segment] = batch.segments;
      const fragmented = segment !== undefined && batch.segments.length === 1
        && fragmentLimit !== undefined && segment.source.length > fragmentLimit;
      const res: Result<CachedBatch & { usage?: Usage }> = fragmented
        ? await translateFragments(batch, segment, fragmentLimit)
        : await translateBatch(provider, batch, opts, signal, opts.resilient ? { splitBadResponse: false, timeoutSplits: 0 } : {});
      tries += 1;
      if (!res.ok) {
        stores.checkpoints.upsert({ jobId, batchId: batch.batchId, state: 'failed', attempts: tries, usage: null });
        return res.error;
      }
      ({ items, model } = res.value);
      usage = res.value.usage;
      if (opts.validation) {
        const validateOnly = { ...opts.validation, maxRetries: 0 };
        let fixed = await correctBatch(
          provider, batch.batchId, batch.segments, items, opts, fragmented ? validateOnly : opts.validation, signal,
          (p) => onEvent?.({ type: 'correction.progress', jobId, ...p }),
        );
        if (!fixed.ok && opts.resilient && fixed.error.code === 'PROVIDER_TIMEOUT') {
          // Keep the valid targets; leave only the targets still needing correction blocked.
          fixed = await correctBatch(provider, batch.batchId, batch.segments, items, opts, validateOnly);
        }
        if (!fixed.ok) {
          stores.checkpoints.upsert({ jobId, batchId: batch.batchId, state: 'failed', attempts: tries, usage: null });
          return fixed.error;
        }
        items = fixed.value.items;
        issuesById = fixed.value.issues;
        blockedIds = fixed.value.blockedIds;
        stats.corrections += fixed.value.attempts;
        usage = addUsage(usage, fixed.value.usage);
      }
      source = 'provider';
      stats.translated += 1;

    }

    const originals = [...batch.segments];
    const expanded = [...items];
    const leader = new Map<string, string>();
    for (const item of items) {
      for (const other of repeated.get(item.id) ?? []) {
        originals.push(other);
        expanded.push({ id: other.id, target: item.target });
        leader.set(other.id, item.id);
      }
    }
    const applied = applyTargets(originals, expanded, `${provider.info.id}/${model}`).map((s) => {
      const representative = leader.get(s.id) ?? s.id;
      const issues = issuesById?.get(representative)?.map(issue => ({ ...issue, segmentId: s.id }));
      const blocked = blockedIds.has(representative);
      if (blocked) stats.blocked += 1;
      return {
        ...s,
        ...(blocked ? { status: 'blocked' as const } : {}),
        ...(issues?.length ? { issues } : {}),
      };
    });
    const commit = (): void => {
      if (source === 'provider') {
        if (blockedIds.size === 0) stores.cache.set(key, JSON.stringify({ items, model }), jobId);
      }
      stores.checkpoints.upsert({ jobId, batchId: batch.batchId, state: 'done', attempts: tries, usage: usage ?? checkpoint?.usage ?? null, result: applied,
        identities: Object.fromEntries(originals.map(s => [s.id, identity(s)])) });
    };
    if (stores.transaction) stores.transaction(commit);
    else commit();
    for (const [i, s] of applied.entries()) {
      ready += Number(isReady(s)) - Number(isReady(originals[i]!));
      translatedById.set(s.id, s);
    }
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
    return undefined;
  };

  let lastDeferred: BfError | undefined;
  interface IsolationBudget {
    attempts: number;
    timeouts: number;
    error?: BfError;
  }
  const runAdaptive = async (batch: PlannedBatch, budget: IsolationBudget): Promise<BfError | undefined> => {
    if (signal?.aborted) return { code: 'CANCELLED', message: 'tradução cancelada' };
    const error = budget.attempts >= MAX_ISOLATION_REQUESTS || budget.timeouts >= MAX_TIMEOUTS_PER_BATCH ? budget.error : await runBatch(batch);
    budget.attempts++;
    if (error?.code === 'PROVIDER_TIMEOUT') budget.timeouts++;
    if (error) budget.error = error;
    if (!error || !opts.resilient || (error.code !== 'PROVIDER_TIMEOUT' && error.code !== 'PROVIDER_BAD_RESPONSE')) return error;
    if (budget.attempts < MAX_ISOLATION_REQUESTS && budget.timeouts < MAX_TIMEOUTS_PER_BATCH && batch.segments.length > 1) {
      const middle = Math.ceil(batch.segments.length / 2);
      for (const [i, segments] of [batch.segments.slice(0, middle), batch.segments.slice(middle)].entries()) {
        const batchId = `${batch.batchId}.${i}`;
        const fatal = await runAdaptive({ ...batch, batchId, segments, request: buildRequest(batchId, segments, opts) }, budget);
        if (fatal) return fatal;
      }
    } else {
      stats.deferredSegments += batch.segments.reduce((n, s) => n + 1 + (repeated.get(s.id)?.length ?? 0), 0);
      lastDeferred = error;
    }
    return undefined;
  };

  let nextBatch = 0;
  let finished = 0;
  let saved = 0;
  let saving = false;
  let failuresWithoutProgress = 0;
  let terminalError: BfError | undefined;
  const stop = (error: BfError): void => {
    if (!terminalError || terminalError.code === 'CANCELLED') terminalError = error;
  };
  const cancelled = { code: 'CANCELLED', message: 'job cancelado' } as const;

  async function work(): Promise<void> {
    while (nextBatch < batches.length && !terminalError) {
      if (signal?.aborted) {
        stop(cancelled);
        return;
      }
      const batch = batches[nextBatch++]!;
      let error: BfError | undefined;
      try {
        error = await runAdaptive(batch, { attempts: 0, timeouts: 0 });
      } catch (cause) {
        error = storageError(cause) ?? { code: 'PROVIDER_UNAVAILABLE', message: 'falha inesperada ao processar lote da tradução' };
      }
      if (error) {
        stop(error);
        return;
      }
      progress(++finished);
      failuresWithoutProgress = batch.segments.some((segment) => translatedById.has(segment.id)) ? 0 : failuresWithoutProgress + 1;
      if (lastDeferred && failuresWithoutProgress >= MAX_BATCHES_WITHOUT_PROGRESS) {
        stop(lastDeferred);
        return;
      }
      if (opts.persistProgress && !saving && finished - saved >= 32) {
        saving = true;
        const checkpoint = finished;
        try {
          await opts.persistProgress(outcome('completed').segments);
          saved = checkpoint;
        } catch (cause) {
          stop(storageError(cause) ?? { code: 'WORKSPACE_MISSING', message: 'não foi possível salvar o progresso da tradução' });
        } finally {
          saving = false;
        }
      }
    }
  }

  progress(0);
  await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, work));
  if (terminalError) return outcome(terminalError.code === 'CANCELLED' ? 'cancelled' : 'failed', terminalError);
  return outcome(stats.deferredSegments ? 'partial' : 'completed');
}
