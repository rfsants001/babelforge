import type {
  BfError,
  GlossarySuggestRequest,
  GlossarySuggestResponse,
  HealthCheckResult,
  ProviderInfo,
  Result,
  ReviewRequest,
  ReviewResponse,
  TranslationProvider,
  TranslationRequest,
  TranslationResponse,
} from '@babelforge/contracts';

export interface MockProviderOptions {
  /** Prepended to every source text. Default: `[pt-BR] `. */
  prefix?: string;
  /** Removes the first protected token of the segment with this id, to exercise validation. */
  tamper?: { removeTokenFromId?: string };
  /** The Nth call (1-based, counting every `translate` call) returns PROVIDER_UNAVAILABLE. */
  failOnBatch?: number;
  /** Artificial delay for each `translate` and `healthCheck` call. Default: 0. */
  latencyMs?: number;
  /** Review: these ids get `fix` with the suggestion `target + " (revisado)"`; every other item is `ok`. */
  reviewFixIds?: readonly string[];
}

export const MOCK_MODEL = 'mock-1';

const DEFAULT_PREFIX = '[pt-BR] ';

function fail(code: BfError['code'], message: string): Result<never> {
  return { ok: false, error: { code, message } };
}

/** Resolves true after `ms`, or false early if `signal` aborts first. */
function sleep(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal?.aborted);
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Rough token estimate used by the mock: one token per four characters, rounded up. */
function tokensFor(chars: number): number {
  return Math.ceil(chars / 4);
}

/**
 * Deterministic provider for tests and CI (TECHNICAL_SPECIFICATION §8).
 * The target is `prefix + source`, so protected tokens survive unchanged unless `tamper` is set.
 */
export function createMockProvider(options: MockProviderOptions = {}): TranslationProvider {
  const prefix = options.prefix ?? DEFAULT_PREFIX;
  const tamperId = options.tamper?.removeTokenFromId;
  const failOnBatch = options.failOnBatch;
  const latencyMs = options.latencyMs ?? 0;
  let calls = 0;

  const estimate = (req: TranslationRequest): number =>
    tokensFor(req.segments.reduce((sum, seg) => sum + seg.source.length, 0));

  const info: ProviderInfo = {
    id: 'mock',
    kind: 'mock',
    displayName: 'Mock (determinístico)',
    local: true,
    models: [MOCK_MODEL],
  };

  return {
    info,

    async healthCheck(signal?: AbortSignal): Promise<Result<HealthCheckResult>> {
      if (!(await sleep(latencyMs, signal))) return fail('CANCELLED', 'health check cancelado');
      return { ok: true, value: { latencyMs, model: MOCK_MODEL } };
    },

    async translate(req: TranslationRequest, signal?: AbortSignal): Promise<Result<TranslationResponse>> {
      calls += 1;
      const callIndex = calls;

      if (!(await sleep(latencyMs, signal)) || signal?.aborted) {
        return fail('CANCELLED', 'tradução cancelada');
      }
      if (failOnBatch === callIndex) {
        return fail('PROVIDER_UNAVAILABLE', `falha simulada no lote ${callIndex}`);
      }

      let outChars = 0;
      const items = req.segments.map((seg) => {
        let target = prefix + seg.source;
        if (seg.id === tamperId && seg.protectedTokens.length > 0) {
          target = target.replace(seg.protectedTokens[0] ?? '', '');
        }
        outChars += target.length;
        return { id: seg.id, target };
      });

      return {
        ok: true,
        value: {
          batchId: req.batchId,
          items,
          usage: { inputTokens: estimate(req), outputTokens: tokensFor(outChars) },
          model: MOCK_MODEL,
        },
      };
    },

    async review(req: ReviewRequest, signal?: AbortSignal): Promise<Result<ReviewResponse>> {
      if (!(await sleep(latencyMs, signal)) || signal?.aborted) return fail('CANCELLED', 'revisão cancelada');
      const fix = new Set(options.reviewFixIds ?? []);
      return {
        ok: true,
        value: {
          batchId: req.batchId,
          items: req.items.map((i) =>
            fix.has(i.id) ? { id: i.id, verdict: 'fix' as const, suggestion: `${i.target} (revisado)`, comment: 'sugestão simulada' } : { id: i.id, verdict: 'ok' as const },
          ),
          model: MOCK_MODEL,
        },
      };
    },

    /** Capitalized candidates are names (kept); the rest get `[pt-BR] term`. */
    async suggestGlossary(req: GlossarySuggestRequest, signal?: AbortSignal): Promise<Result<GlossarySuggestResponse>> {
      if (!(await sleep(latencyMs, signal)) || signal?.aborted) return fail('CANCELLED', 'sugestão cancelada');
      return {
        ok: true,
        value: {
          batchId: req.batchId,
          items: req.candidates.map(({ term }) =>
            /^[A-Z]/.test(term)
              ? { term, kind: 'name' as const, caseSensitive: true }
              : { term, translation: `${prefix}${term}`, kind: 'other' as const, caseSensitive: false },
          ),
          model: MOCK_MODEL,
        },
      };
    },

    estimateTokens: estimate,
  };
}
