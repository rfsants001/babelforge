import { z } from 'zod';
import { AdapterIdSchema, LangTagSchema, Sha256Schema } from './base.js';
import { GlossaryEntrySchema } from './project.js';

export const MAX_EXCHANGE_BYTES = 96 * 1024 * 1024;
export const ExchangeFormatSchema = z.enum(['backup', 'review']);
export type ExchangeFormat = z.infer<typeof ExchangeFormatSchema>;
export const ExchangeDocumentSchema = z.object({
  version: z.literal(1),
  format: ExchangeFormatSchema,
  adapterId: AdapterIdSchema,
  build: Sha256Schema,
  sourceLang: LangTagSchema,
  targetLang: LangTagSchema,
  entries: z.array(z.object({
    id: z.string().min(1).max(4000),
    sourceHash: Sha256Schema,
    target: z.string().min(1).max(100_000),
    reviewed: z.boolean(),
  })).max(300_000),
  glossary: z.array(GlossaryEntrySchema).max(5000).optional(),
});
export type ExchangeDocument = z.infer<typeof ExchangeDocumentSchema>;
export const ExchangeSummarySchema = z.object({
  applicable: z.number().int().nonnegative(),
  conflicts: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  glossaryAdded: z.number().int().nonnegative(),
});
export type ExchangeSummary = z.infer<typeof ExchangeSummarySchema>;
