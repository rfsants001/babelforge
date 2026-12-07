import { z } from 'zod';
import {
  AdapterIdSchema, GameIdSchema, IsoDateTimeSchema, LangTagSchema, ProviderIdSchema, Sha256Schema, SpdxSchema,
} from './base.js';

export const GlossaryEntrySchema = z.object({
  term: z.string().min(1),
  translation: z.string().optional(), // absent = "do not translate"
  caseSensitive: z.boolean(),
  notes: z.string().optional(),
  kind: z.enum(['name', 'place', 'item', 'ui', 'other']),
});
export type GlossaryEntry = z.infer<typeof GlossaryEntrySchema>;

export const CharacterSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  aliases: z.array(z.string()),
  gender: z.enum(['m', 'f', 'n', 'unknown']).optional(),
  voice: z.string().optional(),
  addressForm: z.enum(['tu', 'você', 'vós', 'senhor']).optional(),
});
export type Character = z.infer<typeof CharacterSchema>;

export const ProjectManifestSchema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, 'expected ULID'),
  name: z.string().min(1),
  gameId: GameIdSchema,
  gameTitle: z.string().min(1),
  adapterId: AdapterIdSchema,
  adapterVersion: z.string(),
  languages: z.object({
    source: LangTagSchema,
    target: LangTagSchema,
    reference: LangTagSchema.optional(),
  }),
  baseline: z.object({
    storeBuildId: z.string().optional(),
    files: z.record(z.string(), Sha256Schema),
  }),
  translation: z.object({
    providerChain: z.array(ProviderIdSchema).min(1),
    batchSize: z.number().int().positive().default(40),
    maxRetries: z.number().int().nonnegative().default(2),
    budget: z.object({
      maxInputTokens: z.number().int().positive().optional(),
      maxOutputTokens: z.number().int().positive().optional(),
      maxCostUsd: z.number().nonnegative().optional(),
    }).optional(),
    styleGuide: z.string().optional(),
    /** Provider that reviews the translation (T-053); absent = no AI review. Best a different model. */
    reviewer: ProviderIdSchema.optional(),
  }),
  credits: z.object({
    authors: z.array(z.string()),
    translationLicense: SpdxSchema.default('CC-BY-4.0'),
  }),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type ProjectManifest = z.infer<typeof ProjectManifestSchema>;
