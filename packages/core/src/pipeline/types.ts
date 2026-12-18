import type {
  Adapter,
  BfError,
  CompatibilityReport,
  EngineDetection,
  GameInstall,
  GlossaryEntry,
  LangTag,
  Logger,
  PipelineEvent,
  Result,
  StoreScanner,
  TranslationProvider,
  TranslationPlan,
  Segment,
  TranslationScope,
  ValidationContext,
} from '@babelforge/contracts';
import type { EngineDetectorRegistry } from '@babelforge/engine-detector';
import type { JobStats } from '@babelforge/translation-engine';
import type { AdapterRegistry } from './registry.js';
import type { JobView } from './job-state.js';
import type { PipelineStores } from './stores.js';

/** Execution order. `inspect` = scan + inspect; `verify` = verifyOnCopy. */
export const STAGES = [
  'inspect',
  'project',
  'extract',
  'translate',
  'review',
  'validate',
  'apply',
  'build',
  'patch',
  'verify',
  'installer',
] as const;
export type StageName = (typeof STAGES)[number];

/** External tools, injected as paths (never looked up inside the core except GenPat/makensis defaults on PATH). */
export interface PipelineTools {
  unityBin?: string;
  /** GenPat (VPatch generator). Default: found on PATH. */
  genPat?: string;
  /** makensis. Default: found on PATH. */
  makensis?: string;
  /** Windows `bf-patcher.exe` that is embedded into the installer. */
  patcherExe: string;
  /** `bf-patcher` runnable on THIS machine (verifyOnCopy). Default: `patcherExe` (only valid on Windows). */
  patcherBin?: string;
}

export interface PipelineDeps {
  adapters: AdapterRegistry;
  detectors: EngineDetectorRegistry;
  /** Resolves a provider id (`mock`, `openai-compatible`, ...). Undefined = unknown provider. */
  providerFactory: (providerId: string) => TranslationProvider | undefined;
  stores: PipelineStores;
  logger: Logger;
  tools: PipelineTools;
  /** Extra store scanners (Steam, Epic...). The manual scanner is always available. */
  scanners?: readonly StoreScanner[];
  now?: () => Date;
  newId?: () => string;
}

export interface PipelineRequest {
  /** Workspace directory (created when missing). Holds the project, translations, work/, out/. */
  projectDir: string;
  /** Game folder. Required by the `inspect` stage; later stages read it from the project. */
  gamePath?: string;
  /** Needed when the project is created. Default en -> pt-BR. */
  languages?: { source: LangTag; target: LangTag };
  /** Provider id used to translate. Default: the project's first provider, else `mock`. */
  provider?: string;
  /** First stage to run. Default `inspect`. */
  from?: StageName;
  /** Last stage to run. Default `installer`. */
  to?: StageName;
  /** Explicit sibling edition. Only exact, validated language and context matches are eligible. */
  reuseFrom?: string;
  batchSize?: number;
  scope?: TranslationScope;
  /** Correction re-prompts per batch (T-025). */
  maxRetries?: number;
  authors?: string[];
  /** Directory of the `.bfpatch` (default `<projectDir>/out`). */
  patchDir?: string;
  /** Installer `.exe` path (default `<projectDir>/out/Babelforge-<game>-<lang>-setup.exe`). */
  installerFile?: string;
  /** Isolated, synthetic patch with a distinct identifier and test label. */
  patchTest?: boolean;
  /** Version anchor inside the install dir. Default: the first executable. */
  anchorFile?: string;
  /** Reuse an existing job id (resume continues the same checkpoints). */
  jobId?: string;
  /** Provider that reviews the translation (T-053); saved in the project. Absent = the project's, or no review. */
  reviewer?: string;
  /** Style guide for the model (register, how to address the player...); saved in the project. */
  styleGuide?: string;
}

export interface RunOptions {
  signal?: AbortSignal;
  onEvent?: (event: PipelineEvent) => void;
}

export interface PipelineArtifacts {
  projectManifest?: string;
  segmentFiles?: string[];
  patchFile?: string;
  installerFile?: string;
}

export interface PipelineResult {
  jobId: string;
  projectDir: string;
  /** Stages that completed in this run. */
  stages: StageName[];
  artifacts: PipelineArtifacts;
  report?: CompatibilityReport;
  translation?: JobStats;
  validation?: { issues: number; errors: number; blocked: number };
  /** AI review of this run: segments sent to the reviewer and how many came back `fix`. */
  review?: { reviewer: string; reviewed: number; flagged: number };
}

export interface InspectResult {
  game: GameInstall;
  detections: EngineDetection[];
  adapterId: string | null;
  report: CompatibilityReport;
}

export interface Pipeline {
  previewTarget(projectDir: string, id: string, hash: string, signal: AbortSignal): Promise<Result<string>>;
  previewSegments(projectDir: string): Promise<Result<Segment[]>>;
  plan(projectDir: string, scope?: TranslationScope, refresh?: boolean): Promise<Result<TranslationPlan>>;
  /** Adds the output constraints of the registered adapter for this project. */
  validationContext(context: ValidationContext): ValidationContext;
  /** Runs `from..to` as one job. Never throws: failures come back as `{ ok:false, error }`. */
  run(req: PipelineRequest, opts?: RunOptions): Promise<Result<PipelineResult>>;
  /** Continues a failed/cancelled/interrupted job from the stage that did not complete. */
  resume(jobId: string, opts?: RunOptions): Promise<Result<PipelineResult>>;
  /** Registers the folder (manual store) or lists games of the injected scanners. */
  scan(path?: string, signal?: AbortSignal): Promise<Result<GameInstall[]>>;
  /** Detects engine + adapter and returns the compatibility report; writes nothing. */
  inspect(gamePath: string, signal?: AbortSignal, targetLang?: LangTag): Promise<Result<InspectResult>>;
  jobs: {
    get(jobId: string): JobView | undefined;
    list(projectDir?: string): JobView[];
  };
  /** Glossário do projeto (T-052): a IA só propõe; entra no glossary.json com `accept` ou `save`. */
  glossary: {
    list(projectDir: string): Promise<Result<{ glossary: GlossaryEntry[]; suggestions: GlossaryEntry[]; suggestedBy?: string }>>;
    suggest(projectDir: string, providerId: string, signal?: AbortSignal): Promise<Result<{ candidates: number; suggestions: GlossaryEntry[] }>>;
    accept(projectDir: string, terms?: readonly string[]): Promise<Result<{ added: GlossaryEntry[]; remaining: number }>>;
    save(projectDir: string, entries: readonly GlossaryEntry[]): Promise<Result<GlossaryEntry[]>>;
  };
}

export type { BfError, Adapter, Logger };
