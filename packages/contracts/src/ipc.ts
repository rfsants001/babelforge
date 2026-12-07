import { z } from 'zod';
import { GameIdSchema, LangTagSchema, ProviderIdSchema, Sha256Schema, SpdxSchema, resultSchema } from './base.js';
import { CompatibilityReportSchema } from './adapter.js';
import { GameInstallSchema } from './game.js';
import { ProjectManifestSchema } from './project.js';
import { PipelineEventSchema } from './events.js';
import { SegmentStatusSchema } from './segment.js';
import { ValidationIssueSchema } from './validation.js';

export const JobKindSchema = z.enum(['translate', 'validate', 'apply', 'build', 'verify', 'patch-test', 'installer']);
export type JobKind = z.infer<typeof JobKindSchema>;

/** Segment as the editor grid needs it (no hashes or token lists). */
export const SegmentViewSchema = z.object({
  id: z.string().min(1),
  source: z.string(),
  target: z.string(),
  status: SegmentStatusSchema,
  file: z.string(),
  speaker: z.string().optional(),
  issues: z.array(ValidationIssueSchema).optional(),
});
export type SegmentView = z.infer<typeof SegmentViewSchema>;

export const SEGMENTS_MAX_PAGE = 500;
export const SEGMENT_TARGET_MAX = 20_000;

/** What the installer wizard shows. `outputDir` is chosen via `dialog.pickFolder`. */
export const InstallerMetaSchema = z.object({
  title: z.string().trim().min(1).max(120),
  authors: z.array(z.string().trim().min(1).max(80)).min(1).max(20),
  license: SpdxSchema,
});
export type InstallerMeta = z.infer<typeof InstallerMetaSchema>;

/** Readiness of a translation provider, for the UI only: never carries credentials or base URLs. */
export const ProviderStatusSchema = z.object({
  providerId: z.string().min(1),
  model: z.string().optional(),
  status: z.enum(['ready', 'unreachable', 'model_missing', 'unconfigured']),
});
export type ProviderStatus = z.infer<typeof ProviderStatusSchema>;

/**
 * IPC channel allowlist with request/response schemas. Main validates before executing.
 * Paths from the renderer are never trusted: `library.addManual` takes a path chosen via
 * native dialog and is re-checked by PathGuard in main. Every response is a Result envelope.
 */
export const IpcChannels = {
  'library.scan': {
    request: z.object({ stores: z.array(z.enum(['steam', 'epic', 'gog', 'xbox'])).optional() }),
    response: resultSchema(z.object({ games: z.array(GameInstallSchema) })),
  },
  'library.addManual': {
    request: z.object({ path: z.string().min(1) }),
    response: resultSchema(GameInstallSchema),
  },
  'project.inspect': {
    request: z.object({ gameId: GameIdSchema }),
    response: resultSchema(CompatibilityReportSchema),
  },
  'project.create': {
    request: z.object({
      gameId: GameIdSchema,
      adapterId: z.string().min(1),
      name: z.string().min(1),
      sourceLang: LangTagSchema,
      targetLang: LangTagSchema,
      providerChain: z.array(ProviderIdSchema).min(1),
    }),
    response: resultSchema(ProjectManifestSchema),
  },
  'project.open': {
    request: z.object({ projectId: z.string().min(1) }),
    response: resultSchema(ProjectManifestSchema),
  },
  'job.start': {
    request: z.object({ projectId: z.string().min(1), kind: JobKindSchema }),
    response: resultSchema(z.object({ jobId: z.string().min(1) })),
  },
  'job.cancel': {
    request: z.object({ jobId: z.string().min(1) }),
    response: resultSchema(z.object({ cancelled: z.boolean() })),
  },
  'job.pause': {
    request: z.object({ jobId: z.string().min(1) }),
    response: resultSchema(z.object({ paused: z.boolean() })),
  },
  'job.resume': {
    request: z.object({ jobId: z.string().min(1) }),
    response: resultSchema(z.object({ resumed: z.boolean() })),
  },
  'segments.list': {
    request: z.object({
      projectId: z.string().min(1),
      offset: z.number().int().min(0).default(0),
      limit: z.number().int().min(1).max(SEGMENTS_MAX_PAGE).default(100),
      status: SegmentStatusSchema.optional(),
      search: z.string().max(200).optional(),
    }),
    response: resultSchema(
      z.object({
        /** Matches after status/search filters. */
        total: z.number().int().nonnegative(),
        offset: z.number().int().nonnegative(),
        segments: z.array(SegmentViewSchema),
        /** Whole project, ignoring filters. */
        counts: z.partialRecord(SegmentStatusSchema, z.number().int().nonnegative()),
      }),
    ),
  },
  'segments.update': {
    request: z.object({
      projectId: z.string().min(1),
      segmentId: z.string().min(1),
      target: z.string().max(SEGMENT_TARGET_MAX),
    }),
    response: resultSchema(z.object({ segment: SegmentViewSchema, issues: z.array(ValidationIssueSchema) })),
  },
  'dialog.pickFolder': {
    request: z.object({ title: z.string().max(200).optional() }),
    response: resultSchema(z.object({ path: z.string().min(1).nullable() })),
  },
  'validation.list': {
    request: z.object({ projectId: z.string().min(1) }),
    response: resultSchema(z.object({ issues: z.array(ValidationIssueSchema) })),
  },
  'provider.status': {
    request: z.object({ providerId: z.string().min(1).max(200) }),
    response: resultSchema(ProviderStatusSchema),
  },
  'installer.build': {
    request: z.object({ projectId: z.string().min(1), outputDir: z.string().min(1), ...InstallerMetaSchema.shape }),
    response: resultSchema(z.object({ installerPath: z.string(), sha256: Sha256Schema })),
  },
} as const;

export type IpcChannel = keyof typeof IpcChannels;
export type IpcRequest<C extends IpcChannel> = z.infer<(typeof IpcChannels)[C]['request']>;
export type IpcResponse<C extends IpcChannel> = z.infer<(typeof IpcChannels)[C]['response']>;

/** Events pushed main -> renderer via window.bf.on (allowlist). */
export const IpcEventChannels = { pipeline: PipelineEventSchema } as const;
export type IpcEventChannel = keyof typeof IpcEventChannels;
