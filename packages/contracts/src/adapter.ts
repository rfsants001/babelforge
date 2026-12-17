import { z } from 'zod';
import {
  AdapterIdSchema, BfErrorCodeSchema, GameIdSchema, SemverSchema, SpdxSchema, StabilitySchema, SupportLevelSchema,
  type Logger,
} from './base.js';
import { EngineDetectionSchema, EngineKindSchema, ProtectionReportSchema } from './engine.js';
import { PatchStrategyKindSchema } from './patch.js';
import type { GameInstall } from './game.js';
import type { ProjectManifest } from './project.js';
import type { ExtractedSegment, Segment } from './segment.js';
import { TargetEncodingSchema, ValidationIssueSchema } from './validation.js';

export const AdapterManifestSchema = z.object({
  id: AdapterIdSchema,
  name: z.string().min(1),
  version: SemverSchema,
  engines: z.array(EngineKindSchema).min(1),
  stability: StabilitySchema,
  level: SupportLevelSchema,
  formats: z.array(z.string()),
  targetEncoding: TargetEncodingSchema.optional(),
  patchStrategies: z.array(PatchStrategyKindSchema),
  sidecar: z.object({ id: z.enum(['bf-unreal', 'bf-unity']), minVersion: SemverSchema }).optional(),
  license: SpdxSchema,
});
export type AdapterManifest = z.infer<typeof AdapterManifestSchema>;

export const TextCoverageSchema = z.object({
  kind: z.enum(['game-text', 'menu', 'mods', 'scripts', 'audio', 'images']),
  status: z.enum(['included', 'missing', 'unsupported']),
  segments: z.number().int().nonnegative().optional(),
});

export const CompatibilityReportSchema = z.object({
  gameId: GameIdSchema,
  adapterId: AdapterIdSchema.nullable(),
  engine: EngineDetectionSchema,
  protection: ProtectionReportSchema,
  level: SupportLevelSchema.nullable(),
  strategy: PatchStrategyKindSchema.nullable(),
  estimatedSegments: z.number().int().nonnegative().optional(),
  estimatedChars: z.number().int().nonnegative().optional(),
  textCoverage: z.array(TextCoverageSchema).optional(),
  formatCoverage: z.array(z.object({
    format: z.enum(['unity-catalog', 'unity-textasset', 'unity-i2', 'unreal-int', 'unreal-lbf', 'unreal-ibf', 'unreal-srt', 'unreal-bsm', 'unreal-u', 'unreal-swf']),
    segments: z.number().int().nonnegative(), status: z.literal('unsupported').optional(),
  })).optional(),
  blockers: z.array(z.object({ code: BfErrorCodeSchema, message: z.string() })),
  warnings: z.array(z.string()),
});
export type CompatibilityReport = z.infer<typeof CompatibilityReportSchema>;

/** SPEC names ApplyResult/BuildResult/VerifyResult without defining them; defined here. */
export const ApplyResultSchema = z.object({
  appliedFiles: z.array(z.string()), // relative to workDir/applied
  appliedSegments: z.number().int().nonnegative(),
  skippedSegments: z.number().int().nonnegative(),
});
export type ApplyResult = z.infer<typeof ApplyResultSchema>;

export const BuildResultSchema = z.object({
  outputs: z.array(z.string()), // relative to workDir/build
  strategy: PatchStrategyKindSchema,
});
export type BuildResult = z.infer<typeof BuildResultSchema>;

export const VerifyResultSchema = z.object({
  ok: z.boolean(),
  checkedSegments: z.number().int().nonnegative(),
  issues: z.array(ValidationIssueSchema),
});
export type VerifyResult = z.infer<typeof VerifyResultSchema>;

/** Sidecar (native helper) client; concrete shape defined with the sidecar tasks. */
export interface SidecarClient {
  call<T = unknown>(method: string, params?: unknown, signal?: AbortSignal): Promise<T>;
}

export interface AdapterContext {
  game: GameInstall;
  project: ProjectManifest;
  workDir: string;
  log: Logger;
  signal: AbortSignal;
  sidecar?: SidecarClient;
}

export interface Adapter {
  readonly manifest: AdapterManifest;
  /** Advisory defaults for a new project. Never replace a user's saved settings. */
  readonly translationDefaults?: { styleGuide?: string; cliBatchSize?: number };
  /** Affinity with the game (0..1), used to pick an adapter. */
  detect(ctx: Pick<AdapterContext, 'game' | 'log'>): Promise<number>;
  /** What can be done, strategy, blockers. Writes nothing. */
  inspect(ctx: AdapterContext): Promise<CompatibilityReport>;
  /** Reads resources, returns segments with stable ids. Never writes to the game. */
  extract(ctx: AdapterContext): Promise<ExtractedSegment[]>;
  /** Makes a target compatible with the file format without rewriting the project. */
  prepareExportTarget?(segment: Segment): string;
  /** Applies translated/reviewed targets to copies under workDir/applied. */
  apply(ctx: AdapterContext, segments: Segment[]): Promise<ApplyResult>;
  /** Repackages into workDir/build. */
  build(ctx: AdapterContext): Promise<BuildResult>;
  /** Re-extracts from the build and compares with expected. */
  verify(ctx: AdapterContext, segments: Segment[]): Promise<VerifyResult>;
}
