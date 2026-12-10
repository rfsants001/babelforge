import type {
  BfError,
  Segment,
  TranslationProvider,
  TranslationRequest,
  Usage,
  ValidationContext,
  ValidationIssue,
  ValidationRule,
} from '@babelforge/contracts';
import { defaultRules, validateSegments } from '@babelforge/validation';
import { buildRequest, type RequestContext } from './batching.js';
import { addUsage, applyTargets, translateBatch } from './translate-batch.js';

export const DEFAULT_MAX_RETRIES = 2;

export interface CorrectionOptions {
  context: ValidationContext;
  rules?: readonly ValidationRule[];
  /** Max correction re-prompts per batch. Default 2; 0 disables re-prompting (errors go straight to `blocked`). */
  maxRetries?: number;
}

export interface CorrectionProgress {
  batchId: string;
  /** 1-based correction attempt about to be sent. */
  attempt: number;
  maxRetries: number;
  /** Segments being re-prompted. */
  pending: number;
}

export interface CorrectedBatch {
  /** Final targets, one per input segment (the last attempt wins). */
  items: { id: string; target: string }[];
  /** Ids still failing with `error` issues after the retries were exhausted. */
  blockedIds: Set<string>;
  /** Remaining issues (errors of blocked segments + warnings) by segment id. */
  issues: Map<string, ValidationIssue[]>;
  /** Usage of the correction calls only. */
  usage?: Usage;
  /** Number of correction provider calls made. */
  attempts: number;
}

/**
 * Validates freshly translated `items` and re-prompts the provider only with segments that have `error` issues,
 * sending the rejected target and the issue messages. Bounded by `maxRetries`; warnings never trigger a retry.
 */
export async function correctBatch(
  provider: TranslationProvider,
  batchId: string,
  segments: readonly Segment[],
  items: readonly { id: string; target: string }[],
  rctx: RequestContext,
  opts: CorrectionOptions,
  signal?: AbortSignal,
  onProgress?: (p: CorrectionProgress) => void,
): Promise<{ ok: true; value: CorrectedBatch } | { ok: false; error: BfError }> {
  const maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
  const targets = new Map(items.map((i) => [i.id, i.target]));
  let usage: Usage | undefined;
  let attempts = 0;

  const validate = (): ValidationIssue[] =>
    validateSegments(
      applyTargets(segments, [...targets].map(([id, target]) => ({ id, target })), 'validation'),
      opts.context,
      opts.rules ?? defaultRules,
    );
  const errorsById = (all: readonly ValidationIssue[]): Map<string, string[]> => {
    const map = new Map<string, string[]>();
    for (const i of all) if (i.severity === 'error') map.set(i.segmentId, [...(map.get(i.segmentId) ?? []), i.message]);
    return map;
  };
  let issues = validate();

  while (attempts < maxRetries) {
    const errors = errorsById(issues);
    const bad = segments.filter((s) => errors.has(s.id));
    if (bad.length === 0) break;
    if (signal?.aborted) return { ok: false, error: { code: 'CANCELLED', message: 'tradução cancelada' } };
    attempts += 1;
    onProgress?.({ batchId, attempt: attempts, maxRetries, pending: bad.length });

    const base = buildRequest(`${batchId}.fix${attempts}`, bad, rctx);
    const req: TranslationRequest = {
      ...base,
      segments: base.segments.map((s) => ({
        ...s,
        correction: { previousAttempt: targets.get(s.id) ?? '', issues: errors.get(s.id) ?? [] },
      })),
    };
    const res = await translateBatch(provider, { batchId: req.batchId, segments: bad, request: req }, rctx, signal, { splitBadResponse: false });
    if (!res.ok) {
      // A malformed correction response just burns the attempt; real provider failures abort.
      if (res.error.code === 'PROVIDER_BAD_RESPONSE') continue;
      return { ok: false, error: res.error };
    }
    usage = addUsage(usage, res.value.usage);
    for (const it of res.value.items) targets.set(it.id, it.target);
    issues = validate();
  }

  const blockedIds = new Set(errorsById(issues).keys());
  const byId = new Map<string, ValidationIssue[]>();
  for (const i of issues) byId.set(i.segmentId, [...(byId.get(i.segmentId) ?? []), i]);
  return {
    ok: true,
    value: {
      items: segments.map((s) => ({ id: s.id, target: targets.get(s.id) ?? '' })),
      blockedIds,
      issues: byId,
      attempts,
      ...(usage ? { usage } : {}),
    },
  };
}
