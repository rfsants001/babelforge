import { z } from 'zod';
import { LangTagSchema, ProviderIdSchema, type Result } from './base.js';
import { SegmentContextSchema } from './segment.js';
import { CharacterSchema, GlossaryEntrySchema } from './project.js';

export const ProviderInfoSchema = z.object({
  id: ProviderIdSchema,
  kind: z.enum(['api', 'cli-agent', 'mock']),
  displayName: z.string(),
  local: z.boolean(),
  models: z.array(z.string()).optional(),
});
export type ProviderInfo = z.infer<typeof ProviderInfoSchema>;

export const UsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  /** Already included in inputTokens. */
  cachedInputTokens: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
});
export type Usage = z.infer<typeof UsageSchema>;

export const TranslationRequestSchema = z.object({
  batchId: z.string().min(1),
  sourceLang: LangTagSchema,
  targetLang: LangTagSchema,
  segments: z.array(z.object({
    id: z.string().min(1),
    source: z.string(),
    context: SegmentContextSchema,
    protectedTokens: z.array(z.string()),
    /** Correction re-prompt only: the rejected target and the validation messages it must fix. */
    correction: z.object({ previousAttempt: z.string(), issues: z.array(z.string()) }).optional(),
  })),
  glossary: z.array(GlossaryEntrySchema),
  characters: z.array(CharacterSchema),
  styleGuide: z.string().optional(),
  previousTranslations: z.array(z.object({ source: z.string(), target: z.string() })).optional(),
});
export type TranslationRequest = z.infer<typeof TranslationRequestSchema>;

/** Strict model output protocol: {"items":[{"id","target"}]}. */
export const TranslationResponseSchema = z.object({
  batchId: z.string().min(1),
  items: z.array(z.object({ id: z.string().min(1), target: z.string() })),
  usage: UsageSchema.optional(),
  model: z.string(),
});
export type TranslationResponse = z.infer<typeof TranslationResponseSchema>;

/** SPEC references ReviewRequest/ReviewResponse without defining them; defined here. */
export const ReviewRequestSchema = z.object({
  batchId: z.string().min(1),
  sourceLang: LangTagSchema,
  targetLang: LangTagSchema,
  items: z.array(z.object({
    id: z.string().min(1),
    source: z.string(),
    target: z.string(),
    context: SegmentContextSchema,
  })),
  glossary: z.array(GlossaryEntrySchema),
  styleGuide: z.string().optional(),
});
export type ReviewRequest = z.infer<typeof ReviewRequestSchema>;

export const ReviewResponseSchema = z.object({
  batchId: z.string().min(1),
  items: z.array(z.object({
    id: z.string().min(1),
    verdict: z.enum(['ok', 'fix']),
    suggestion: z.string().optional(),
    comment: z.string().optional(),
  })),
  usage: UsageSchema.optional(),
  model: z.string(),
});
export type ReviewResponse = z.infer<typeof ReviewResponseSchema>;

/**
 * Glossary suggestion (T-052): only candidate terms with a couple of example lines go to the model,
 * never the whole game (RNF-05). The result is a proposal: nothing enters glossary.json without the user.
 */
export const GlossarySuggestRequestSchema = z.object({
  batchId: z.string().min(1),
  sourceLang: LangTagSchema,
  targetLang: LangTagSchema,
  candidates: z.array(z.object({ term: z.string().min(1), examples: z.array(z.string()).max(3) })),
  styleGuide: z.string().optional(),
});
export type GlossarySuggestRequest = z.infer<typeof GlossarySuggestRequestSchema>;

export const GlossarySuggestResponseSchema = z.object({
  batchId: z.string().min(1),
  items: z.array(GlossaryEntrySchema),
  usage: UsageSchema.optional(),
  model: z.string(),
});
export type GlossarySuggestResponse = z.infer<typeof GlossarySuggestResponseSchema>;

export const HealthCheckResultSchema = z.object({
  latencyMs: z.number().nonnegative(),
  model: z.string(),
  /** false when the server answered but does not list the configured model (e.g. not pulled in Ollama). */
  modelAvailable: z.boolean().optional(),
});
export type HealthCheckResult = z.infer<typeof HealthCheckResultSchema>;

export interface TranslationProvider {
  readonly info: ProviderInfo;
  healthCheck(signal?: AbortSignal): Promise<Result<HealthCheckResult>>;
  translate(req: TranslationRequest, signal?: AbortSignal): Promise<Result<TranslationResponse>>;
  review?(req: ReviewRequest, signal?: AbortSignal): Promise<Result<ReviewResponse>>;
  suggestGlossary?(req: GlossarySuggestRequest, signal?: AbortSignal): Promise<Result<GlossarySuggestResponse>>;
  estimateTokens(req: TranslationRequest): number;
}
