import { readFileSync } from 'node:fs';
import {
  GlossaryEntrySchema,
  ReviewResponseSchema,
  TranslationResponseSchema,
  type BfError,
  type GlossaryEntry,
  type GlossarySuggestRequest,
  type GlossarySuggestResponse,
  type Result,
  type ReviewRequest,
  type ReviewResponse,
  type TranslationRequest,
  type TranslationResponse,
  type Usage,
} from '@babelforge/contracts';

/**
 * Protocolo de tradução comum a todos os providers de modelo (API e agente CLI):
 * o mesmo prompt de sistema, o lote como DADO em JSON (SECURITY T5) e a mesma checagem estrita da resposta.
 */
export const PROMPT_VERSION = 'translate.v1';
export const SYSTEM_PROMPT = readFileSync(new URL(`../prompts/${PROMPT_VERSION}.md`, import.meta.url), 'utf8').trim();

export const REVIEW_PROMPT_VERSION = 'review.v1';
export const REVIEW_SYSTEM_PROMPT = readFileSync(new URL(`../prompts/${REVIEW_PROMPT_VERSION}.md`, import.meta.url), 'utf8').trim();

export const GLOSSARY_PROMPT_VERSION = 'glossary.v1';
export const GLOSSARY_SYSTEM_PROMPT = readFileSync(new URL(`../prompts/${GLOSSARY_PROMPT_VERSION}.md`, import.meta.url), 'utf8').trim();

/** JSON Schema da resposta do modelo (para CLIs que aceitam saída estruturada). */
export const RESPONSE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, target: { type: 'string' } },
        required: ['id', 'target'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
} as const;

export function fail(code: BfError['code'], message: string, hint?: string): Result<never> {
  return { ok: false, error: hint ? { code, message, hint } : { code, message } };
}

/** Game text goes in as DATA inside a JSON document (SECURITY T5). */
export function buildUserMessage(req: TranslationRequest): string {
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

export function estimateTokens(req: TranslationRequest): number {
  return Math.ceil((SYSTEM_PROMPT.length + buildUserMessage(req).length) / 4);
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

/**
 * Valida o texto devolvido pelo modelo contra o lote pedido: JSON no schema, mesmos ids,
 * sem extra, duplicado ou faltando. Falha vira PROVIDER_BAD_RESPONSE (o engine faz bisseção).
 */
export function readTranslation(req: TranslationRequest, text: string, model: string, usage?: Usage): Result<TranslationResponse> {
  let parsed: unknown;
  try {
    parsed = parseModelJson(text);
  } catch (e) {
    return fail('PROVIDER_BAD_RESPONSE', e instanceof Error ? e.message : 'JSON inválido');
  }
  const candidate = TranslationResponseSchema.safeParse({
    batchId: req.batchId,
    items: (parsed as { items?: unknown } | null)?.items,
    model,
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
}

/** JSON Schema da revisão (strict: todos os campos obrigatórios; vazio = ausente). */
export const REVIEW_JSON_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          verdict: { type: 'string', enum: ['ok', 'fix'] },
          suggestion: { type: 'string' },
          comment: { type: 'string' },
        },
        required: ['id', 'verdict', 'suggestion', 'comment'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
} as const;

/** Lote de revisão como DADO (SECURITY T5). */
export function buildReviewMessage(req: ReviewRequest): string {
  return JSON.stringify({
    sourceLang: req.sourceLang,
    targetLang: req.targetLang,
    styleGuide: req.styleGuide,
    glossary: req.glossary,
    items: req.items,
  });
}

/** Mesma checagem estrita de ids da tradução; strings vazias de schema strict viram ausentes. */
export function readReview(req: ReviewRequest, text: string, model: string, usage?: Usage): Result<ReviewResponse> {
  let parsed: unknown;
  try {
    parsed = parseModelJson(text);
  } catch (e) {
    return fail('PROVIDER_BAD_RESPONSE', e instanceof Error ? e.message : 'JSON inválido');
  }
  const raw = (parsed as { items?: unknown } | null)?.items;
  const items = Array.isArray(raw)
    ? raw.map((i: Record<string, unknown>) =>
        Object.fromEntries(Object.entries(i ?? {}).filter(([k, v]) => !((k === 'suggestion' || k === 'comment') && v === ''))),
      )
    : raw;
  const candidate = ReviewResponseSchema.safeParse({ batchId: req.batchId, items, model, ...(usage ? { usage } : {}) });
  if (!candidate.success) {
    return fail('PROVIDER_BAD_RESPONSE', `JSON fora do schema: ${candidate.error.issues[0]?.message ?? 'inválido'}`);
  }
  const expected = new Set(req.items.map((s) => s.id));
  const seen = new Set(candidate.data.items.map((i) => i.id));
  const extra = candidate.data.items.filter((i) => !expected.has(i.id)).map((i) => `id extra: ${i.id}`);
  const missing = [...expected].filter((id) => !seen.has(id)).map((id) => `id faltando: ${id}`);
  const dup = candidate.data.items.length !== seen.size ? ['id duplicado'] : [];
  const problems = [...extra, ...missing, ...dup];
  if (problems.length > 0) return fail('PROVIDER_BAD_RESPONSE', problems.slice(0, 5).join('; '));
  return { ok: true, value: candidate.data };
}

/** JSON Schema da sugestão de glossário (strict). */
export const GLOSSARY_JSON_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          term: { type: 'string' },
          translation: { type: 'string' },
          kind: { type: 'string', enum: ['name', 'place', 'item', 'ui', 'other'] },
          caseSensitive: { type: 'boolean' },
          notes: { type: 'string' },
        },
        required: ['term', 'translation', 'kind', 'caseSensitive', 'notes'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
} as const;

export function buildGlossaryMessage(req: GlossarySuggestRequest): string {
  return JSON.stringify({ sourceLang: req.sourceLang, targetLang: req.targetLang, styleGuide: req.styleGuide, candidates: req.candidates });
}

/**
 * Lê a sugestão: só termos pedidos (o modelo não inventa entradas), sem duplicados;
 * `translation` vazia = "não traduzir" (campo ausente no glossário).
 */
export function readGlossarySuggestion(req: GlossarySuggestRequest, text: string, model: string, usage?: Usage): Result<GlossarySuggestResponse> {
  let parsed: unknown;
  try {
    parsed = parseModelJson(text);
  } catch (e) {
    return fail('PROVIDER_BAD_RESPONSE', e instanceof Error ? e.message : 'JSON inválido');
  }
  const raw = (parsed as { items?: unknown } | null)?.items;
  if (!Array.isArray(raw)) return fail('PROVIDER_BAD_RESPONSE', 'JSON fora do schema: items ausente');
  const asked = new Set(req.candidates.map((c) => c.term));
  const seen = new Set<string>();
  const items: GlossaryEntry[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    const cleaned = Object.fromEntries(Object.entries(r ?? {}).filter(([k, v]) => !((k === 'translation' || k === 'notes') && v === '')));
    const entry = GlossaryEntrySchema.safeParse(cleaned);
    if (!entry.success || !asked.has(entry.data.term) || seen.has(entry.data.term)) continue;
    seen.add(entry.data.term);
    items.push(entry.data);
  }
  return { ok: true, value: { batchId: req.batchId, items, model, ...(usage ? { usage } : {}) } };
}
