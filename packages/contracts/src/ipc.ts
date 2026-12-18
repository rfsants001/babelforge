import { RetroIpcChannels } from './retro.js';
import { z } from 'zod';
import { safeAiEndpoint, GameIdSchema, LangTagSchema, ProviderIdSchema, Sha256Schema, SpdxSchema, resultSchema } from './base.js';
import { CompatibilityReportSchema } from './adapter.js';
import { GameInstallSchema } from './game.js';
import { GlossaryEntrySchema, ProjectManifestSchema } from './project.js';
import { PipelineEventSchema } from './events.js';
import { SegmentCategorySchema, SegmentStatusSchema } from './segment.js';
import { ExchangeDocumentSchema, ExchangeFormatSchema, ExchangeSummarySchema } from './exchange.js';
import { InstalledPatchIdSchema, TranslationInstallStateSchema, TranslationReportLocatorSchema, TranslationReportMatchSchema } from './library-translation.js';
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
  category: SegmentCategorySchema.optional(),
  scene: z.string().optional(),
  previousSource: z.string().optional(),
  sourceHash: Sha256Schema.optional(),
  suggestion: z.string().optional(),
  history: z.array(z.object({ target: z.string(), at: z.string() })).max(10).optional(),
  speaker: z.string().optional(),
  issues: z.array(ValidationIssueSchema).optional(),
});
export type SegmentView = z.infer<typeof SegmentViewSchema>;

export const TranslationScopeSchema = z.object({
  category: SegmentCategorySchema.optional(),
  sampleSize: z.number().int().positive().max(200).optional(),
  tokenBudget: z.number().int().positive().max(100_000_000).optional(),
});
export type TranslationScope = z.infer<typeof TranslationScopeSchema>;

export const QualityGroupSchema = z.object({
  file: z.string(), category: SegmentCategorySchema,
  total: z.number().int().positive(), pending: z.number().int().nonnegative(),
  possibleCopies: z.number().int().nonnegative(), reviewed: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(), approvedCopies: z.number().int().nonnegative(),
});
export type QualityGroup = z.infer<typeof QualityGroupSchema>;

export const TranslationPlanSchema = z.object({
  detected: z.number().int().nonnegative(),
  reused: z.number().int().nonnegative(),
  new: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  removed: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  selected: z.number().int().nonnegative(),
  estimatedInput: z.number().int().nonnegative(),
  estimatedOutput: z.number().int().nonnegative(),
  categories: z.array(SegmentCategorySchema),
});
export type TranslationPlan = z.infer<typeof TranslationPlanSchema>;

export const SEGMENTS_MAX_PAGE = 500;
export const SEGMENT_TARGET_MAX = 20_000;

/** What the installer wizard shows. `outputDir` is chosen via `dialog.pickFolder`. */
export const InstallerMetaSchema = z.object({
  title: z.string().trim().min(1).max(120),
  authors: z.array(z.string().trim().min(1).max(80)).min(1).max(20),
  license: SpdxSchema,
});
export type InstallerMeta = z.infer<typeof InstallerMetaSchema>;

const UsageTask = z.enum(['translate', 'fragment', 'correction', 'review', 'glossary']);
export const ProjectUsageSchema = z.object({
  cachedInputTokens: z.number().int().nonnegative().nullable().optional(),
  breakdown: z.array(z.object({ task: UsageTask, calls: z.number(), inputTokens: z.number(), outputTokens: z.number() })).optional(),
  unresolved: z.array(z.object({ ref: z.string(), task: UsageTask, estimate: z.number() })).optional(),
  calls: z.number().int().nonnegative(), inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative(),
  costUsd: z.number().nullable(), reserved: z.number().int().nonnegative(), uncertain: z.number().int().nonnegative(),
  unmeasured: z.number().int().nonnegative(), limit: z.number().int().positive().nullable(), remaining: z.number().int().nonnegative().nullable(),
  lastJob: z.object({ inputTokens: z.number(), outputTokens: z.number() }).optional(),
});
export type ProjectUsage = z.infer<typeof ProjectUsageSchema>;

/** Readiness of a translation provider, for the UI only: never carries credentials or base URLs. */
export const ProviderStatusSchema = z.object({
  providerId: z.string().min(1),
  model: z.string().optional(),
  session: z.enum(['unverified', 'verified']).optional(),
  status: z.enum(['ready', 'unreachable', 'model_missing', 'unconfigured']),
});
export type ProviderStatus = z.infer<typeof ProviderStatusSchema>;

/** What removing a game from the library would affect. Read-only; nothing changes on disk. */
export const GameRemovalInfoSchema = z.object({
  gameId: GameIdSchema,
  title: z.string(),
  /** The app has a translation project (workspace) for this game. */
  hasProject: z.boolean(),
  projectName: z.string().optional(),
  projectId: z.string().optional(),
  /** A Babelforge patch is installed in the game folder (bf-patcher receipt present). Removing does NOT uninstall it. */
  patchInstalled: z.boolean(),
  /** A job is running for the game's project: removal is refused until it ends. */
  jobRunning: z.boolean(),
});
export type GameRemovalInfo = z.infer<typeof GameRemovalInfoSchema>;

const HttpUrlSchema = z
  .string()
  .max(500)
  .url()
  .refine(safeAiEndpoint, 'Remote providers require HTTPS');

export const CliModelSchema = z.string().trim().max(120)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*(?:\[[a-zA-Z0-9]+\])?$/);
export const CliModelsSchema = z.object({
  codex: CliModelSchema.nullable().optional(),
  'claude-code': CliModelSchema.nullable().optional(),
});
export type CliModels = z.infer<typeof CliModelsSchema>;

/** Translation AI choices, as the settings screen sees them. Never carries the API key itself. */
export const AiSettingsViewSchema = z.object({
  /** The OpenAI-compatible server (Ollama, LM Studio, LAN or cloud) used by provider id `openai-compatible`. */
  endpoint: z
    .object({
      baseUrl: z.string(),
      model: z.string(),
      hasApiKey: z.boolean(),
      /** Data stays on this machine/LAN. */
      local: z.boolean(),
    })
    .nullable(),
  /** Provider new projects use; null = the person has not chosen yet. */
  defaultProvider: ProviderIdSchema.nullable(),
  cliModels: CliModelsSchema.optional(),
  /** What the UI can offer. `cli-agent` uses the person's own logged-in CLI (Claude Code, Codex). */
  providers: z.array(z.object({ id: ProviderIdSchema, kind: z.enum(['endpoint', 'cli-agent']), configured: z.boolean() })),
  /** OS secure storage is available, so an API key can be saved. */
  canStoreSecrets: z.boolean(),
});
export type AiSettingsView = z.infer<typeof AiSettingsViewSchema>;

/**
 * IPC channel allowlist with request/response schemas. Main validates before executing.
 * Paths from the renderer are never trusted: `library.addManual` takes a path chosen via
 * native dialog and is re-checked by PathGuard in main. Every response is a Result envelope.
 */
export const IpcChannels = {
  ...RetroIpcChannels,
  'library.scan': {
    request: z.object({ recover: z.boolean().optional(), stores: z.array(z.enum(['steam', 'epic', 'gog', 'xbox'])).optional() }),
    response: resultSchema(z.object({ games: z.array(GameInstallSchema), recovery: z.object({
      recovered: z.number().int().nonnegative(), unresolved: z.number().int().nonnegative().nullable(),
    }).optional() })),
  },
  'library.addManual': {
    request: z.object({ path: z.string().min(1) }),
    response: resultSchema(GameInstallSchema),
  },
  /** Read-only check before removing (drives the confirmation dialog). */
  'library.translationStatus': {
    request: z.object({ gameId: GameIdSchema, verify: z.boolean().default(false) }),
    response: resultSchema(TranslationInstallStateSchema),
  },
  'library.updateTranslation': {
    request: z.object({ gameId: GameIdSchema, patchId: InstalledPatchIdSchema }),
    response: resultSchema(TranslationInstallStateSchema),
  },
  'library.restoreTranslation': {
    request: z.object({ gameId: GameIdSchema, patchId: InstalledPatchIdSchema }),
    response: resultSchema(TranslationInstallStateSchema),
  },
  'report.locate': {
    request: TranslationReportLocatorSchema,
    response: resultSchema(TranslationReportMatchSchema),
  },
  'library.removePreview': {
    request: z.object({ gameId: GameIdSchema }),
    response: resultSchema(GameRemovalInfoSchema),
  },
  /**
   * Forgets the game in the library. NEVER touches the game folder. With `deleteProject`
   * the app's own workspace for it (translations) is deleted too, and undo is no longer possible.
   */
  'library.remove': {
    request: z.object({ gameId: GameIdSchema, deleteProject: z.boolean().default(false), clearLegacyCache: z.boolean().optional() }),
    response: resultSchema(z.object({ projectDeleted: z.boolean(), canRestore: z.boolean() })),
  },
  /** Undo of a `library.remove` without `deleteProject`, within the same app session. */
  'library.restore': {
    request: z.object({ gameId: GameIdSchema }),
    response: resultSchema(GameInstallSchema),
  },
  'project.inspect': {
    request: z.object({ gameId: GameIdSchema, targetLang: LangTagSchema.optional() }),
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
  'project.export': {
    request: z.object({ projectId: z.string().min(1), outputDir: z.string().min(1), format: ExchangeFormatSchema }),
    response: resultSchema(z.object({ path: z.string() })),
  },
  'project.import': {
    request: z.object({ projectId: z.string().min(1), document: ExchangeDocumentSchema, apply: z.boolean().default(false) }),
    response: resultSchema(ExchangeSummarySchema),
  },
  'project.usage': {
    request: z.object({ projectId: z.string().min(1), limit: z.number().int().positive().max(1_000_000_000).nullable().optional(),
      acknowledge: z.boolean().optional() }),
    response: resultSchema(ProjectUsageSchema),
  },
  'project.plan': {
    request: z.object({ projectId: z.string().min(1), scope: TranslationScopeSchema.optional() }),
    response: resultSchema(TranslationPlanSchema),
  },
  'project.refresh': {
    request: z.object({ projectId: z.string().min(1) }),
    response: resultSchema(TranslationPlanSchema),
  },
  'job.recoverable': {
    request: z.object({ projectId: z.string().min(1) }),
    response: resultSchema(z.object({ jobId: z.string().nullable() })),
  },
  'job.start': {
    request: z.object({ projectId: z.string().min(1), kind: JobKindSchema, scope: TranslationScopeSchema.optional() }),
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
      category: SegmentCategorySchema.optional(),
      blockingOnly: z.boolean().optional(),
      search: z.string().max(200).optional(),
      file: z.string().max(4000).optional(),
      exact: z.string().max(4000).optional(),
      review: z.enum(['ai-review', 'needs-review', 'possible-copy', 'pending']).optional(),
    }),
    response: resultSchema(
      z.object({
        /** Matches after status/search filters. */
        total: z.number().int().nonnegative(),
        offset: z.number().int().nonnegative(),
        segments: z.array(SegmentViewSchema),
        files: z.array(z.string()).optional(),
        /** Whole project, ignoring filters. */
        counts: z.partialRecord(SegmentStatusSchema, z.number().int().nonnegative()),
      }),
    ),
  },
  'segments.suggest': {
    request: z.object({ projectId: z.string().min(1), segmentId: z.string().min(1), aiPreview: Sha256Schema.optional() }),
    response: resultSchema(z.object({ target: z.string().optional() })),
  },
  'segments.update': {
    request: z.object({
      projectId: z.string().min(1),
      segmentId: z.string().min(1),
      target: z.string().max(SEGMENT_TARGET_MAX),
      expectedTarget: z.string().max(SEGMENT_TARGET_MAX).optional(),
      expectedSourceHash: z.string().optional(),
    }),
    response: resultSchema(z.object({ segment: SegmentViewSchema, issues: z.array(ValidationIssueSchema) })),
  },
  'dialog.pickFolder': {
    request: z.object({ title: z.string().max(200).optional() }),
    response: resultSchema(z.object({ path: z.string().min(1).nullable() })),
  },
  'validation.list': {
    request: z.object({ projectId: z.string().min(1) }),
    response: resultSchema(z.object({ issues: z.array(ValidationIssueSchema),
      groups: z.array(QualityGroupSchema).optional(),
      inventory: CompatibilityReportSchema.pick({ textCoverage: true, formatCoverage: true, estimatedSegments: true }).optional(),
      coverage: z.object({ total: z.number().int().nonnegative(), ready: z.number().int().nonnegative(),
        complete: z.boolean(), firstPending: z.string().optional() }).optional(),
    })),
  },
  /** Project settings the UI can change: translator AI, AI reviewer (null = no review) and style guide. */
  'project.updateSettings': {
    request: z.object({
      projectId: z.string().min(1),
      reviewer: ProviderIdSchema.nullable().optional(),
      /** AI that translates this project (replaces the provider chain). */
      translator: ProviderIdSchema.optional(),
      styleGuide: z.string().max(4000).optional(),
    }),
    response: resultSchema(ProjectManifestSchema),
  },
  'glossary.list': {
    request: z.object({ projectId: z.string().min(1) }),
    response: resultSchema(
      z.object({ glossary: z.array(GlossaryEntrySchema), suggestions: z.array(GlossaryEntrySchema), suggestedBy: z.string().optional() }),
    ),
  },
  /** Asks the provider for a proposal (candidates + 2 example lines each); nothing enters the glossary yet. */
  'glossary.suggest': {
    request: z.object({ projectId: z.string().min(1), providerId: z.string().min(1).max(200) }),
    response: resultSchema(z.object({ candidates: z.number().int().nonnegative(), suggestions: z.array(GlossaryEntrySchema) })),
  },
  /** Moves suggestions into glossary.json: all of them, or only `terms`. */
  'glossary.accept': {
    request: z.object({ projectId: z.string().min(1), terms: z.array(z.string().min(1).max(200)).max(500).optional() }),
    response: resultSchema(z.object({ added: z.array(GlossaryEntrySchema), remaining: z.number().int().nonnegative() })),
  },
  /** Replaces the whole glossary (editor). */
  'glossary.save': {
    request: z.object({ projectId: z.string().min(1), entries: z.array(GlossaryEntrySchema).max(5000) }),
    response: resultSchema(z.object({ glossary: z.array(GlossaryEntrySchema) })),
  },
  'provider.status': {
    request: z.object({ providerId: z.string().min(1).max(200), probe: z.literal(true).optional() }),
    response: resultSchema(ProviderStatusSchema),
  },
  'settings.ai.get': {
    request: z.object({}),
    response: resultSchema(AiSettingsViewSchema),
  },
  /**
   * Saves the AI choice. `apiKey` is write-only (goes to the OS vault, never comes back);
   * `endpoint: null` forgets the server and its key. Takes effect for the next job.
   */
  'settings.ai.save': {
    request: z.object({
      endpoint: z
        .object({
          baseUrl: HttpUrlSchema,
          model: z.string().trim().min(1).max(200),
          apiKey: z.string().min(1).max(500).optional(),
          clearApiKey: z.boolean().optional(),
        })
        .nullable()
        .optional(),
      defaultProvider: ProviderIdSchema.nullable().optional(),
      cliModels: CliModelsSchema.optional(),
    }),
    response: resultSchema(AiSettingsViewSchema),
  },
  /** Models the server offers (`GET /models`), to fill a dropdown. Without `baseUrl`, the saved server. */
  'provider.models': {
    request: z.object({ baseUrl: HttpUrlSchema.optional() }),
    response: resultSchema(z.object({ models: z.array(z.string()) })),
  },
  'installer.testPatch': {
    request: z.object({
      projectId: z.string().min(1), outputDir: z.string().min(1), category: SegmentCategorySchema.optional(),
    }),
    response: resultSchema(z.object({ installerPath: z.string(), segments: z.number().int().positive(), total: z.number().int().positive() })),
  },
  'installer.build': {
    request: z.object({ projectId: z.string().min(1), outputDir: z.string().min(1), ...InstallerMetaSchema.shape }),
    response: resultSchema(z.object({ installerPath: z.string(), sha256: Sha256Schema, releasePath: z.string().optional(), metadataPath: z.string().optional() })),
  },
} as const;

export type IpcChannel = keyof typeof IpcChannels;
export type IpcRequest<C extends IpcChannel> = z.infer<(typeof IpcChannels)[C]['request']>;
export type IpcResponse<C extends IpcChannel> = z.infer<(typeof IpcChannels)[C]['response']>;

/** Events pushed main -> renderer via window.bf.on (allowlist). */
export const IpcEventChannels = { pipeline: PipelineEventSchema } as const;
export type IpcEventChannel = keyof typeof IpcEventChannels;
