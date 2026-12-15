import { z } from 'zod';
import { LangTagSchema, ProviderIdSchema, Sha256Schema, resultSchema } from './base.js';
import { UsageSchema } from './provider.js';
import { SegmentCategorySchema } from './segment.js';

export const RetroPlatformSchema = z.enum(['nes', 'snes', 'megadrive', 'n64', 'ps1', 'ps2', 'ps3', 'gb', 'gba']);
export type RetroPlatform = z.infer<typeof RetroPlatformSchema>;
const format = z.enum(['ines', 'snes-rom', 'genesis-bin', 'n64-z64', 'n64-v64', 'n64-n64', 'iso', 'raw-cd', 'ps3-folder', 'gb-rom', 'gba-rom']);
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/);
const positiveOffset = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

export const RetroProfileSchema = z.strictObject({
  version: z.literal(1),
  title: z.string().trim().min(1).max(120),
  platform: RetroPlatformSchema,
  sha256: Sha256Schema,
  sourceLanguage: LangTagSchema.max(35),
  encoding: z.enum(['ascii', 'latin1', 'utf8']),
  slots: z.array(z.strictObject({
    id,
    offset: positiveOffset,
    capacity: z.number().int().min(1).max(4096),
    category: SegmentCategorySchema.optional(),
    /** Required for disc images. The absolute range must be inside this ISO9660 file. */
    file: z.string().min(1).max(360).optional(),
    /** Reserve the final byte for a terminator and pad the rest with NUL. */
    terminated: z.boolean().default(true),
  })).max(5000),
});
export type RetroProfile = z.infer<typeof RetroProfileSchema>;

export const RetroImageSchema = z.object({
  platform: RetroPlatformSchema,
  format,
  name: z.string(),
  bytes: positiveOffset,
  sha256: Sha256Schema,
  patch: z.enum(['bps', 'xdelta']).nullable(),
});
export type RetroImage = z.infer<typeof RetroImageSchema>;

const retroIssue = z.enum(['capacity', 'encoding', 'tokens', 'missing']);
export type RetroIssue = z.infer<typeof retroIssue>;
export const RetroSegmentSchema = z.object({
  id,
  source: z.string(),
  target: z.string().nullable(),
  maxBytes: z.number().int().nonnegative(),
  category: SegmentCategorySchema.optional(),
  file: z.string().optional(),
  issue: retroIssue.optional(),
});
export type RetroSegment = z.infer<typeof RetroSegmentSchema>;
const retroArtifact = z.object({ image: z.string(), patch: z.string(), manifest: z.string(), sha256: Sha256Schema, cue: z.string().optional() });

export const RetroProjectSummarySchema = z.object({
  id: Sha256Schema,
  title: z.string(),
  image: RetroImageSchema,
  sourceLanguage: LangTagSchema,
  targetLanguage: LangTagSchema,
  encoding: RetroProfileSchema.shape.encoding,
  total: z.number().int().nonnegative(),
  translated: z.number().int().nonnegative(),
  usage: UsageSchema.optional(),
  artifact: retroArtifact.optional(),
});
export type RetroProjectSummary = z.infer<typeof RetroProjectSummarySchema>;
export const RetroProjectSchema = RetroProjectSummarySchema.extend({ segments: z.array(RetroSegmentSchema) });
export type RetroProject = z.infer<typeof RetroProjectSchema>;

const selectedImage = z.object({ selection: z.uuid(), image: RetroImageSchema });
const project = z.object({ id: Sha256Schema });

export const RetroIpcChannels = {
  'retro.pickPs3': { request: z.object({}), response: resultSchema(selectedImage.nullable()) },
  'retro.pickImage': { request: z.object({}), response: resultSchema(selectedImage.nullable()) },
  'retro.profileTemplate': { request: z.object({ selection: z.uuid() }), response: resultSchema(z.string().nullable()) },
  'retro.importProfile': {
    request: z.object({ selection: z.uuid(), targetLanguage: LangTagSchema.max(35) }),
    response: resultSchema(RetroProjectSchema.nullable()),
  },
  'retro.list': { request: z.object({}), response: resultSchema(z.array(RetroProjectSummarySchema)) },
  'retro.get': { request: project, response: resultSchema(RetroProjectSchema) },
  'retro.translateBatch': {
    request: project.extend({ providerId: ProviderIdSchema, cursor: z.number().int().min(0).max(5000).default(0) }),
    response: resultSchema(z.object({ project: RetroProjectSchema, next: z.number().int().nullable() })),
  },
  'retro.edit': {
    request: project.extend({ segmentId: id, target: z.string().max(4096) }),
    response: resultSchema(RetroProjectSchema),
  },
  'retro.export': { request: project, response: resultSchema(RetroProjectSchema.nullable()) },
  'retro.launch': { request: project, response: resultSchema(z.boolean()) },
} as const;
