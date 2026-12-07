import type {
  BfError,
  CompatibilityReport,
  GameInstall,
  JobKind,
  PipelineEvent,
  ProjectManifest,
  SegmentStatus,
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

/** Segmento como a grade do editor o vê. O contrato IPC ainda não tem canal de segmentos (T-035b). */
export interface EditorSegment {
  id: string;
  source: string;
  target: string;
  status: SegmentStatus;
  speaker?: string;
  file: string;
}

/**
 * Fronteira do renderer com o core. Os componentes só falam com este serviço:
 * em produção `BfCoreService` (window.bf), nos testes `MockCoreService`.
 */
export abstract class CoreService {
  abstract scan(): Promise<GameInstall[]>;
  abstract addFolder(path: string): Promise<GameInstall>;
  abstract inspect(gameId: string): Promise<CompatibilityReport>;
  abstract createProject(req: NewProject): Promise<ProjectManifest>;
  abstract startJob(projectId: string, kind: JobKind): Promise<string>;
  abstract cancelJob(jobId: string): Promise<boolean>;
  abstract validate(projectId: string): Promise<ValidationIssue[]>;
  abstract buildInstaller(projectId: string, outputDir: string): Promise<{ installerPath: string; sha256: string }>;
  abstract listSegments(projectId: string): Promise<EditorSegment[]>;
  abstract onPipeline(cb: (event: PipelineEvent) => void): () => void;
}
