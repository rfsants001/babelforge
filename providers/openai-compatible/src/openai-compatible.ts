import { readFileSync } from 'node:fs';
import {
  TranslationResponseSchema,
  type BfError,
  type HealthCheckResult,
  type ProviderInfo,
  type Result,
  type TranslationProvider,
  type TranslationRequest,
  type TranslationResponse,
  type Usage,
} from '@babelforge/contracts';

export const PROMPT_VERSION = 'translate.v1';
const SYSTEM_PROMPT = readFileSync(new URL(`../prompts/${PROMPT_VERSION}.md`, import.meta.url), 'utf8').trim();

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

function fail(code: BfError['code'], message: string, hint?: string): Result<never> {
  return { ok: false, error: hint ? { code, message, hint } : { code, message } };
}

/** Extracts a JSON value from model text, tolerating ```json fences and surrounding prose. */
export function parseModelJson(text: string): unknown {
  const trimmed = text.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidates = [fence?.[1]?.trim(), trimmed];
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(trimmed.slice(first, last + 1));
  for (const c of candidates) {
    if (!c) continue;
    try {
      return JSON.parse(c) as unknown;
    } catch {
      /* try next candidate */
    }
  }
  throw new Error('resposta do modelo não contém JSON válido');
}

/** Game text goes in as DATA inside a JSON document (SECURITY T5). */
function buildUserMessage(req: TranslationRequest): string {
  return JSON.stringify({
    sourceLang: req.sourceLang,
    targetLang: req.targetLang,
    styleGuide: req.styleGuide,
    glossary: req.glossary,
    characters: req.characters,
    previousTranslations: req.previousTranslations,
    segments: req.segments,
  });
}

function readUsage(body: unknown): Usage | undefined {
  const u = (body as { usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } } | null)?.usage;
  if (!u) return undefined;
  const { prompt_tokens: i, completion_tokens: o } = u;
  if (typeof i !== 'number' || typeof o !== 'number' || i < 0 || o < 0) return undefined;
  return { inputTokens: Math.trunc(i), outputTokens: Math.trunc(o) };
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
    const timeout = AbortSignal.timeout(options.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await fetch(`${baseUrl}${path}`, { ...init, headers: headers(), signal: combined });
    } catch (e) {
      if (signal?.aborted) return fail('CANCELLED', 'requisição cancelada');
      if (timeout.aborted) return fail('PROVIDER_UNAVAILABLE', `timeout após ${options.timeoutMs}ms`);
      return fail('PROVIDER_UNAVAILABLE', `falha de rede: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (res.status === 429) return fail('PROVIDER_RATE_LIMIT', 'limite de requisições do provider (HTTP 429)');
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 300);
      const hint = res.status === 401 || res.status === 403 ? 'verifique a API key' : undefined;
      return fail('PROVIDER_UNAVAILABLE', `HTTP ${res.status}${detail ? `: ${detail}` : ''}`, hint);
    }
    try {
      return { ok: true, value: (await res.json()) as unknown };
    } catch {
      if (signal?.aborted) return fail('CANCELLED', 'requisição cancelada');
      if (timeout.aborted) return fail('PROVIDER_UNAVAILABLE', `timeout após ${options.timeoutMs}ms`);
      return fail('PROVIDER_BAD_RESPONSE', 'corpo da resposta HTTP não é JSON');
    }
  }

  const estimate = (req: TranslationRequest): number =>
    Math.ceil((SYSTEM_PROMPT.length + buildUserMessage(req).length) / 4);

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
              { role: 'system', content: SYSTEM_PROMPT },
              { role: 'user', content: buildUserMessage(req) },
            ],
          }),
        },
        signal,
      );
      if (!res.ok) return res;

      const content = (res.value as { choices?: { message?: { content?: unknown } }[] } | null)?.choices?.[0]?.message
        ?.content;
      if (typeof content !== 'string') return fail('PROVIDER_BAD_RESPONSE', 'resposta sem choices[0].message.content');

      let parsed: unknown;
      try {
        parsed = parseModelJson(content);
      } catch (e) {
        return fail('PROVIDER_BAD_RESPONSE', e instanceof Error ? e.message : 'JSON inválido');
      }

      const usage = readUsage(res.value);
      const candidate = TranslationResponseSchema.safeParse({
        batchId: req.batchId,
        items: (parsed as { items?: unknown } | null)?.items,
        model: options.model,
        ...(usage ? { usage } : {}),
      });
      if (!candidate.success) {
        return fail('PROVIDER_BAD_RESPONSE', `JSON fora do schema: ${candidate.error.issues[0]?.message ?? 'inválido'}`);
      }

      const expected = new Set(req.segments.map((s) => s.id));
      const seen = new Set<string>();
      const problems: string[] = [];
      for (const item of candidate.data.items) {
        if (!expected.has(item.id)) problems.push(`id extra: ${item.id}`);
        else if (seen.has(item.id)) problems.push(`id duplicado: ${item.id}`);
        seen.add(item.id);
      }
      for (const id of expected) if (!seen.has(id)) problems.push(`id faltando: ${id}`);
      if (problems.length > 0) {
        return fail('PROVIDER_BAD_RESPONSE', problems.slice(0, 5).join('; '), 'o engine tenta de novo com lote menor');
      }
      return { ok: true, value: candidate.data };
    },

    estimateTokens: estimate,
  };
}
