import { z } from 'zod';
import { GameInstallSchema } from './game.js';
import { ProjectManifestSchema } from './project.js';
import { SafeRelativePathSchema } from './patch.js';
import { Sha256Schema } from './base.js';

export const InstalledPatchIdSchema = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
export const PatchConflictDetailSchema = z.object({
  path: SafeRelativePathSchema,
  kind: z.enum(['installed-missing', 'installed-hash', 'installed-unavailable', 'backup-unavailable', 'backup-hash']),
  expected: Sha256Schema.optional(),
  actual: Sha256Schema.optional(),
});
export const InstalledTranslationSchema = z.object({
  patchId: InstalledPatchIdSchema,
  name: z.string().max(512).optional(),
  version: z.string().max(80).optional(),
  revision: Sha256Schema.optional(),
  installedAt: z.string().max(80).optional(),
  files: z.number().int().nonnegative().optional(),
  integrity: z.enum(['unchecked', 'verified', 'changed', 'unavailable']),
  canUpdate: z.boolean(),
  conflicts: z.array(PatchConflictDetailSchema).max(100).optional(),
});
export type InstalledTranslation = z.infer<typeof InstalledTranslationSchema>;

export const TranslationInstallStateSchema = z.object({
  installed: z.array(InstalledTranslationSchema),
  recoveryRequired: z.boolean(),
  busy: z.boolean(),
});
export type TranslationInstallState = z.infer<typeof TranslationInstallStateSchema>;

export const MAX_REPORT_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_REPORT_FILE_BYTES = 3 * 1024 * 1024;

export const TranslationReportLocatorSchema = z.object({
  patchId: InstalledPatchIdSchema,
  segmentId: z.string().min(1).max(1024).optional(),
  sourceHash: Sha256Schema.optional(),
  query: z.string().trim().min(1).max(200).optional(),
});

export const TranslationReportSchema = TranslationReportLocatorSchema.extend({
  version: z.literal(1),
  patchVersion: z.string().max(80).optional(),
  patchRevision: Sha256Schema.optional(),
  kind: z.enum(['untranslated', 'clipping', 'wording', 'other']),
  description: z.string().trim().min(1).max(1000),
  image: z.object({
    mime: z.enum(['image/png', 'image/jpeg']),
    base64: z.base64().max(4 * Math.ceil(MAX_REPORT_IMAGE_BYTES / 3)),
  }).refine(({ mime, base64 }) => mime === 'image/png' ? base64.startsWith('iVBORw0KGgo') : base64.startsWith('/9j/')).optional(),
});
export type TranslationReport = z.infer<typeof TranslationReportSchema>;

export const TranslationReportMatchSchema = z.object({
  project: ProjectManifestSchema,
  game: GameInstallSchema,
  match: z.enum(['exact', 'changed', 'ambiguous', 'not-found']),
  segmentId: z.string().optional(),
  query: z.string().optional(),
});
export type TranslationReportMatch = z.infer<typeof TranslationReportMatchSchema>;
