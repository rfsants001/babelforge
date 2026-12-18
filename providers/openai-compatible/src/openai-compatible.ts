import {
  safeAiEndpoint,
  type GlossarySuggestRequest,
  type GlossarySuggestResponse,
  type HealthCheckResult,
  type ProviderInfo,
  type Result,
  type ReviewRequest,
  type ReviewResponse,
  type TranslationProvider,
  type TranslationRequest,
  type TranslationResponse,
  type Usage,
} from '@babelforge/contracts';
import {
  buildGlossaryMessage,
  buildReviewMessage,
  buildUserMessage,
  estimateTokens,
  fail,
  GLOSSARY_SYSTEM_PROMPT,
  readGlossarySuggestion,
  readReview,
  readTranslation,
  REVIEW_SYSTEM_PROMPT,
  SYSTEM_PROMPT,
} from '@babelforge/provider-kit';

export { parseModelJson, PROMPT_VERSION } from '@babelforge/provider-kit';

export interface OpenAICompatibleOptions {
  /** Default: Ollama local. */
  baseUrl?: string;
  model: string;
  apiKey?: string;
  timeoutMs: number;
  /** Does the data stay on this machine/LAN? Default: derived from `baseUrl`. */
  local?: boolean;
  /** Provider id; default `openai-compatible`. */
  id?: string;
  displayName?: string;
}

export const DEFAULT_BASE_URL = 'http://localhost:11434/v1';

/** localhost, loopback, link-local, RFC1918 and IPv6 ULA hosts count as local/LAN. */
export function isLocalBaseUrl(baseUrl: string): boolean {
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true;
  if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe80:/.test(host)) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
}

function readUsage(body: unknown): Usage | undefined {
  const u = (body as { usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; prompt_tokens_details?: { cached_tokens?: unknown } } } | null)?.usage;
  if (!u) return undefined;
  const { prompt_tokens: i, completion_tokens: o } = u;
  if (typeof i !== 'number' || typeof o !== 'number' || i < 0 || o < 0) return undefined;
  const cached = u.prompt_tokens_details?.cached_tokens;
  return { inputTokens: Math.trunc(i), outputTokens: Math.trunc(o),
    ...(typeof cached === 'number' && Number.isSafeInteger(cached) && cached >= 0 && cached <= i ? { cachedInputTokens: cached } : {}) };
}

export function createOpenAICompatibleProvider(options: OpenAICompatibleOptions): TranslationProvider {
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  const local = options.local ?? isLocalBaseUrl(baseUrl);

  const info: ProviderInfo = {
    id: options.id ?? 'openai-compatible',
    kind: 'api',
    displayName: options.displayName ?? `OpenAI-compatible (${new URL(baseUrl).host})`,
    local,
    models: [options.model],
  };

  function headers(): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json' };
    if (options.apiKey) h['authorization'] = `Bearer ${options.apiKey}`;
    return h;
  }

  /** fetch with timeout; maps network/timeout/abort/HTTP errors to BfError. */
  async function request(path: string, init: RequestInit, signal?: AbortSignal): Promise<Result<unknown>> {
    if (!safeAiEndpoint(baseUrl)) return fail('VALIDATION_FAILED', 'Remote providers require HTTPS');
    const timeout = AbortSignal.timeout(options.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await fetch(`${baseUrl}${path}`, { ...init, headers: headers(), signal: combined, redirect: 'manual' });
    } catch {
      if (signal?.aborted) return fail('CANCELLED', 'requisição cancelada');
      if (timeout.aborted) return fail('PROVIDER_TIMEOUT', `timeout após ${options.timeoutMs}ms`);
      return fail('PROVIDER_UNAVAILABLE', 'falha de rede ao acessar o servidor configurado');
    }
    if (!res.ok) {
      // Error bodies can echo credentials, prompts or game text. Never add them to errors or logs.
      void res.body?.cancel().catch(() => undefined);
      if (res.status === 429) return fail('PROVIDER_RATE_LIMIT', 'limite de requisições do provider (HTTP 429)');
      const hint = res.status === 401 || res.status === 403
        ? 'verifique a API key'
        : res.status >= 300 && res.status < 400 ? 'configure a URL final do servidor, sem redirecionamentos' : undefined;
      return fail('PROVIDER_UNAVAILABLE', 'HTTP ' + res.status, hint);
    }
    try {
      return { ok: true, value: (await res.json()) as unknown };
    } catch {
      if (signal?.aborted) return fail('CANCELLED', 'requisição cancelada');
      if (timeout.aborted) return fail('PROVIDER_TIMEOUT', `timeout após ${options.timeoutMs}ms`);
      return fail('PROVIDER_BAD_RESPONSE', 'corpo da resposta HTTP não é JSON');
    }
  }

  /** Uma chamada de chat com JSON mode: prompt de sistema + dados JSON como mensagem do usuário. */
  async function chat(system: string, user: string, signal?: AbortSignal): Promise<Result<{ content: string; usage?: Usage }>> {
    const res = await request(
      '/chat/completions',
      {
        method: 'POST',
        body: JSON.stringify({
          model: options.model,
          temperature: 0,
          stream: false,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        }),
      },
      signal,
    );
    if (!res.ok) return res;
    const content = (res.value as { choices?: { message?: { content?: unknown } }[] } | null)?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') return fail('PROVIDER_BAD_RESPONSE', 'resposta sem choices[0].message.content');
    const usage = readUsage(res.value);
    return { ok: true, value: { content, ...(usage ? { usage } : {}) } };
  }

  return {
    info,

    async healthCheck(signal?: AbortSignal): Promise<Result<HealthCheckResult>> {
      const started = performance.now();
      const res = await request('/models', { method: 'GET' }, signal);
      if (!res.ok) return res;
      const ids = (res.value as { data?: unknown } | null)?.data;
      const listed = Array.isArray(ids)
        ? ids.map((m) => (m as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === 'string')
        : undefined;
      // Ollama lists `name:tag`; a model configured without a tag resolves to `:latest`.
      const modelAvailable = listed === undefined ? undefined : listed.includes(options.model) || listed.includes(`${options.model}:latest`);
      return {
        ok: true,
        value: {
          latencyMs: Math.round(performance.now() - started),
          model: options.model,
          ...(modelAvailable !== undefined ? { modelAvailable } : {}),
        },
      };
    },

    async translate(req: TranslationRequest, signal?: AbortSignal): Promise<Result<TranslationResponse>> {
      const reply = await chat(SYSTEM_PROMPT, buildUserMessage(req), signal);
      return reply.ok ? readTranslation(req, reply.value.content, options.model, reply.value.usage) : reply;
    },

    async review(req: ReviewRequest, signal?: AbortSignal): Promise<Result<ReviewResponse>> {
      const reply = await chat(REVIEW_SYSTEM_PROMPT, buildReviewMessage(req), signal);
      return reply.ok ? readReview(req, reply.value.content, options.model, reply.value.usage) : reply;
    },

    async suggestGlossary(req: GlossarySuggestRequest, signal?: AbortSignal): Promise<Result<GlossarySuggestResponse>> {
      const reply = await chat(GLOSSARY_SYSTEM_PROMPT, buildGlossaryMessage(req), signal);
      return reply.ok ? readGlossarySuggestion(req, reply.value.content, options.model, reply.value.usage) : reply;
    },

    estimateTokens,
  };
}
