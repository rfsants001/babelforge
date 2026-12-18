import type {
  AiSettingsView,
  BfError,
  CompatibilityReport,
  CliModels,
  GameInstall,
  GameRemovalInfo,
  GlossaryEntry,
  InstallerMeta,
  JobKind,
  PipelineEvent,
  ProjectManifest,
  ProjectUsage,
  QualityGroup,
  ProviderStatus,
  SegmentStatus,
  SegmentCategory,
  TranslationPlan,
  TranslationInstallState,
  TranslationReport,
  TranslationReportMatch,
  ExchangeDocument,
  ExchangeFormat,
  ExchangeSummary,
  TranslationScope,
  ValidationIssue,
} from '@babelforge/contracts';

/** Erro de domínio vindo de um `Result` com `ok:false`. A UI traduz `error.code` via i18n. */
export class BfFailure extends Error {
  constructor(readonly error: BfError) {
    super(error.message);
    this.name = 'BfFailure';
  }
}

export interface NewProject {
  gameId: string;
  adapterId: string;
  name: string;
  sourceLang: string;
  targetLang: string;
  providerChain: string[];
}

/** Segmento como a grade do editor o vê (vem do canal `segments.list`). */
export interface EditorSegment {
  id: string;
  source: string;
  target: string;
  status: SegmentStatus;
  speaker?: string;
  file: string;
  category?: SegmentCategory;
  scene?: string;
  previousSource?: string;
  sourceHash?: string;
  suggestion?: string;
  history?: { target: string; at: string }[];
  issues?: ValidationIssue[];
}

export interface SegmentQuery {
  offset?: number;
  limit?: number;
  status?: SegmentStatus;
  search?: string;
  file?: string;
  exact?: string;
  review?: 'ai-review' | 'needs-review' | 'possible-copy' | 'pending';
  category?: SegmentCategory;
  blockingOnly?: boolean;
}

export interface SegmentsPage {
  total: number;
  offset: number;
  segments: EditorSegment[];
  files?: string[];
  /** Contagem por status do projeto inteiro, ignorando filtros. */
  counts: Partial<Record<SegmentStatus, number>>;
}

export type { AiSettingsView, GameRemovalInfo, GlossaryEntry, InstallerMeta, ProviderStatus };

export interface GlossaryState {
  glossary: GlossaryEntry[];
  /** Proposta da IA ainda não aceita. */
  suggestions: GlossaryEntry[];
  suggestedBy?: string;
}

export interface AiSettingsUpdate {
  /** `null` esquece o servidor e a key dele. */
  endpoint?: { baseUrl: string; model: string; apiKey?: string; clearApiKey?: boolean } | null;
  defaultProvider?: string | null;
  cliModels?: CliModels;
}

export interface ProjectSettings {
  /** Provider que traduz o projeto (troca a cadeia inteira). */
  translator?: string;
  /** Provider que revisa a tradução; `null` desliga a revisão por IA. */
  reviewer?: string | null;
  styleGuide?: string;
}

/**
 * Fronteira do renderer com o core. Os componentes só falam com este serviço:
 * em produção `BfCoreService` (window.bf), nos testes `MockCoreService`.
 */
export abstract class CoreService {
  abstract scan(recover?: boolean, onRecovery?: (info: { recovered: number; unresolved: number | null }) => void): Promise<GameInstall[]>;
  abstract addFolder(path: string): Promise<GameInstall>;
  /** O que remover o jogo afetaria (projeto, patch instalado, job rodando). Não muda nada. */
  abstract translationStatus(gameId: string, verify?: boolean): Promise<TranslationInstallState>;
  abstract updateInstalledTranslation(gameId: string, patchId: string): Promise<TranslationInstallState>;
  abstract restoreInstalledTranslation(gameId: string, patchId: string): Promise<TranslationInstallState>;
  abstract locateReport(report: TranslationReport): Promise<TranslationReportMatch>;
  abstract removeGamePreview(gameId: string): Promise<GameRemovalInfo>;
  /** Tira o jogo da biblioteca; a pasta do jogo nunca é tocada. `deleteProject` apaga as traduções do app. */
  abstract removeGame(gameId: string, deleteProject?: boolean, clearLegacyCache?: boolean): Promise<{ projectDeleted: boolean; canRestore: boolean }>;
  /** Desfaz uma remoção sem `deleteProject` (mesma sessão do app). */
  abstract restoreGame(gameId: string): Promise<GameInstall>;
  abstract inspect(gameId: string, targetLang?: string): Promise<CompatibilityReport>;
  abstract openProject(projectId: string): Promise<ProjectManifest>;
  abstract createProject(req: NewProject): Promise<ProjectManifest>;
  abstract exportProject(projectId: string, outputDir: string, format: ExchangeFormat): Promise<{ path: string }>;
  abstract importProject(projectId: string, document: ExchangeDocument, apply: boolean): Promise<ExchangeSummary>;
  abstract suggestSegment(projectId: string, segmentId: string, aiPreview?: string): Promise<{ target?: string | undefined }>;
  abstract projectUsage(projectId: string, limit?: number | null, acknowledge?: boolean): Promise<ProjectUsage>;
  abstract planProject(projectId: string, scope?: TranslationScope): Promise<TranslationPlan>;
  abstract refreshProject(projectId: string): Promise<TranslationPlan>;
  abstract recoverableJob(projectId: string): Promise<string | null>;
  abstract startJob(projectId: string, kind: JobKind, scope?: TranslationScope): Promise<string>;
  abstract cancelJob(jobId: string): Promise<boolean>;
  async preflight(projectId: string): Promise<{ issues: ValidationIssue[]; groups?: QualityGroup[] | undefined; inventory?: Pick<CompatibilityReport, 'textCoverage' | 'formatCoverage' | 'estimatedSegments'> | undefined; coverage?: { ready: number; total: number; complete: boolean; firstPending?: string | undefined } | undefined }> {
    return { issues: await this.validate(projectId) };
  }
  abstract validate(projectId: string): Promise<ValidationIssue[]>;
  /** Sem `meta`, usa título, autores e licença do projeto. */
  abstract buildTestPatch(projectId: string, outputDir: string, category?: SegmentCategory): Promise<{
    installerPath: string; segments: number; total: number;
  }>;
  abstract buildInstaller(projectId: string, outputDir: string, meta?: InstallerMeta): Promise<{ installerPath: string; sha256: string; releasePath?: string; metadataPath?: string }>;
  /** Todos os segmentos do projeto (pagina o canal `segments.list` por baixo). */
  abstract listSegments(projectId: string): Promise<EditorSegment[]>;
  abstract listSegmentsPage(projectId: string, query?: SegmentQuery): Promise<SegmentsPage>;
  /** Grava o alvo (status vira `reviewed`), revalida no main e devolve os problemas. */
  abstract updateSegment(projectId: string, segmentId: string, target: string, previous?: EditorSegment): Promise<{ segment: EditorSegment; issues: ValidationIssue[] }>;
  abstract pauseJob(jobId: string): Promise<boolean>;
  abstract resumeJob(jobId: string): Promise<boolean>;
  /** Diálogo nativo de pasta; `null` se o usuário cancelar. */
  abstract pickFolder(title?: string): Promise<string | null>;
  /** Prontidão do provider de IA (`ready`, `unreachable`, `model_missing`, `unconfigured`); responde em até ~5 s. */
  abstract providerStatus(providerId: string, probe?: boolean): Promise<ProviderStatus>;
  /** Revisor por IA e guia de estilo do projeto. */
  abstract updateProjectSettings(projectId: string, settings: ProjectSettings): Promise<ProjectManifest>;
  /** IA escolhida (servidor OpenAI-compatível e/ou agentes CLI). Nunca traz a API key. */
  abstract aiSettings(): Promise<AiSettingsView>;
  /** Salva a escolha; `apiKey` só vai, nunca volta. Vale a partir do próximo job. */
  abstract saveAiSettings(req: AiSettingsUpdate): Promise<AiSettingsView>;
  /** Modelos que o servidor oferece (para um dropdown). Sem `baseUrl`, o servidor salvo. */
  abstract listModels(baseUrl?: string): Promise<string[]>;
  abstract listGlossary(projectId: string): Promise<GlossaryState>;
  /** Pede uma proposta de glossário à IA (extrai os textos antes, se preciso). Nada entra sem `acceptGlossary`. */
  abstract suggestGlossary(projectId: string, providerId: string): Promise<{ candidates: number; suggestions: GlossaryEntry[] }>;
  /** Aceita todas as sugestões, ou só `terms`. */
  abstract acceptGlossary(projectId: string, terms?: string[]): Promise<{ added: GlossaryEntry[]; remaining: number }>;
  /** Substitui o glossário inteiro (editor). */
  abstract saveGlossary(projectId: string, entries: GlossaryEntry[]): Promise<GlossaryEntry[]>;
  abstract onPipeline(cb: (event: PipelineEvent) => void): () => void;
}
