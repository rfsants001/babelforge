import { z } from 'zod';
import { GameIdSchema, LangTagSchema, ProviderIdSchema, Sha256Schema, resultSchema } from './base.js';
import { CompatibilityReportSchema } from './adapter.js';
import { GameInstallSchema } from './game.js';
import { ProjectManifestSchema } from './project.js';
import { PipelineEventSchema } from './events.js';
import { ValidationIssueSchema } from './validation.js';

export const JobKindSchema = z.enum(['translate', 'validate', 'apply', 'build', 'verify', 'patch-test', 'installer']);
export type JobKind = z.infer<typeof JobKindSchema>;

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
  'validation.list': {
    request: z.object({ projectId: z.string().min(1) }),
    response: resultSchema(z.object({ issues: z.array(ValidationIssueSchema) })),
  },
  'installer.build': {
    request: z.object({ projectId: z.string().min(1), outputDir: z.string().min(1) }),
    response: resultSchema(z.object({ installerPath: z.string(), sha256: Sha256Schema })),
  },
} as const;

export type IpcChannel = keyof typeof IpcChannels;
export type IpcRequest<C extends IpcChannel> = z.infer<(typeof IpcChannels)[C]['request']>;
export type IpcResponse<C extends IpcChannel> = z.infer<(typeof IpcChannels)[C]['response']>;

/** Events pushed main -> renderer via window.bf.on (allowlist). */
export const IpcEventChannels = { pipeline: PipelineEventSchema } as const;
export type IpcEventChannel = keyof typeof IpcEventChannels;
