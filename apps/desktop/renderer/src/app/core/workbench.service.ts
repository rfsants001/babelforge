import type { TranslationReport, TranslationReportMatch } from '@babelforge/contracts';
import type { TranslationScope } from '@babelforge/contracts';
import { Injectable, computed, inject, signal } from '@angular/core';
import type { BfErrorCode, CompatibilityReport, GameInstall, PipelineEvent, ProjectManifest, SegmentStatus, ValidationIssue } from '@babelforge/contracts';
import { BfFailure, CoreService, type SegmentQuery, type EditorSegment, type GameRemovalInfo, type InstallerMeta, type ProjectSettings } from './core.service';

export type ErrorKey = BfErrorCode | 'UNKNOWN';
export type Phase = 'idle' | 'loading' | 'ready' | 'error';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export const LOG_LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];

export interface LogLine {
  id: number;
  at: string;
  level: LogLevel;
  key: string;
  params: Record<string, string | number>;
}

export type JobState = 'running' | 'paused' | 'finished' | 'partial' | 'failed' | 'cancelled';
export interface JobView {
  id: string;
  kind: string;
  state: JobState;
  progress: number;
  stage?: string;
  batches: number;
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number;
  providerId?: string;
  tempFolderBusy?: boolean;
  coverage?: { ready: number; total: number; deferred: number };
  error?: ErrorKey;
}

export const TRANSLATION_TARGETS = ['pt-BR', 'es', 'fr'] as const;
export type TranslationTarget = (typeof TRANSLATION_TARGETS)[number];

type ExistingProject =
  | { phase: 'loading' }
  | { phase: 'error'; error: ErrorKey }
  | { phase: 'ready'; data: GameRemovalInfo };

export const STATUSES: readonly SegmentStatus[] = ['untranslated', 'draft', 'translated', 'reviewed', 'blocked', 'stale', 'orphaned'];

const MAX_LOG = 500;

/** Estado compartilhado do fluxo Biblioteca -> Relatório -> Projeto -> Editor -> Instalador. */
@Injectable({ providedIn: 'root' })
export class Workbench {
  private readonly core = inject(CoreService);

  readonly games = signal<GameInstall[]>([]);
  readonly recovery = signal<{ recovered: number; unresolved: number | null } | null>(null);
  readonly library = signal<{ phase: Phase; error?: ErrorKey }>({ phase: 'idle' });
  /** Resumo de compatibilidade por jogo (engine/confiança/nível nos cards). `null` = falhou. */
  readonly summaries = signal<Record<string, CompatibilityReport | null>>({});
  readonly selected = signal<GameInstall | null>(null);
  readonly report = signal<{ phase: Phase; error?: ErrorKey; data?: CompatibilityReport }>({ phase: 'idle' });
  readonly project = signal<{ phase: Phase; error?: ErrorKey; data?: ProjectManifest }>({ phase: 'idle' });
  readonly existingProject = signal<ExistingProject>({ phase: 'loading' });
  readonly existingProjectTarget = computed(() => {
    const state = this.existingProject();
    const name = state.phase === 'ready' ? state.data.projectName : undefined;
    // Desktop project names end in their target tag. The IPC preview exposes the name, but not the manifest.
    return TRANSLATION_TARGETS.find((target) => name?.endsWith(` ${target.toUpperCase()}`));
  });
  readonly segments = signal<EditorSegment[]>([]);
  readonly window = signal<{ counts: Partial<Record<SegmentStatus, number>>; files: string[]; total: number; key: string } | null>(null);
  readonly totalSegments = computed(() => {
    const current = this.window();
    return current ? Object.values(current.counts).reduce((sum, n) => sum + n, 0) : this.segments().length;
  });
  readonly remote = computed(() => this.window() !== null);
  private scanVersion = 0;
  readonly reportedIssue = signal<{ report: TranslationReport; location: TranslationReportMatch } | null>(null);
  readonly segmentsPhase = signal<{ phase: Phase; error?: ErrorKey }>({ phase: 'idle' });
  readonly job = signal<JobView | null>(null);
  readonly installer = signal<{ phase: Phase; error?: ErrorKey; path?: string; sha256?: string; releasePath?: string; metadataPath?: string; issues?: ValidationIssue[]; pending?: { ready: number; total: number; firstPending?: string | undefined } }>({ phase: 'idle' });
  readonly logs = signal<LogLine[]>([]);

  /** Contadores por status, derivados dos segmentos. */
  readonly counts = computed(() => {
    const c = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<SegmentStatus, number>;
    if (this.window()) return { ...c, ...this.window()!.counts };
    for (const s of this.segments()) c[s.status]++;
    return c;
  });

  private logSeq = 0;
  private starting = false;
  readonly jobAction = signal(false);
  readonly jobActionError = signal<ErrorKey | null>(null);
  private readonly ignoredReviews = signal<ReadonlySet<string>>(new Set());
  readonly projectIgnoredReviews = computed(() => {
    const prefix = this.project().data?.id + ':';
    return new Set([...this.ignoredReviews()].filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length)));
  });
  readonly savingSegment = signal(false);
  readonly segmentError = signal<ErrorKey | null>(null);

  constructor() {
    this.core.onPipeline((e) => this.onEvent(e));
  }

  // --- Biblioteca ---
  async loadLibrary(recover = false): Promise<void> {
    this.library.set({ phase: 'loading' });
    try {
      this.recovery.set(null);
      this.games.set(await this.core.scan(recover, info => this.recovery.set(info)));
      this.library.set({ phase: 'ready' });
      this.log('info', 'log.scan', { n: this.games().length });
      void this.loadSummaries(this.games());
    } catch (e) {
      this.library.set({ phase: 'error', error: this.fail(e) });
    }
  }

  /** Diálogo nativo: só pastas escolhidas aqui são aceitas pelo main (PathGuard). */
  async pickFolder(title?: string): Promise<string | null> {
    try {
      return await this.core.pickFolder(title);
    } catch (e) {
      this.library.set({ ...this.library(), phase: 'error', error: this.fail(e) });
      return null;
    }
  }

  async addFolder(path: string): Promise<void> {
    this.library.set({ ...this.library(), phase: 'loading' });
    try {
      const game = await this.core.addFolder(path);
      this.games.update((g) => [...g.filter((x) => x.id !== game.id), game]);
      this.library.set({ phase: 'ready' });
      this.log('info', 'log.added', { title: game.title });
      void this.loadSummaries([game]);
    } catch (e) {
      this.library.set({ phase: 'error', error: this.fail(e) });
    }
  }

  readonly removalNotice = signal<{ id: string; title: string; canRestore: boolean; restored?: boolean; error?: ErrorKey } | null>(null);
  readonly restoringGame = signal(false);
  private removalTimeout: ReturnType<typeof setTimeout> | undefined;
  private readonly removalPauses = new Set<string>();
  private removalDeadline = 0;
  private removalRemaining = 8000;

  async removeGame(id: string, title: string, deleteProject: boolean, clearLegacyCache = false): Promise<void> {
    const result = await (clearLegacyCache ? this.core.removeGame(id, deleteProject, true) : this.core.removeGame(id, deleteProject));
    this.games.update((games) => games.filter((game) => game.id !== id));
    this.summaries.update(({ [id]: _removed, ...remaining }) => { void _removed; return remaining; });
    if (this.selected()?.id === id) {
      this.selected.set(null);
      this.report.set({ phase: 'idle' });
      this.project.set({ phase: 'idle' });
      this.existingProject.set({ phase: 'loading' });
      this.segments.set([]);
      this.window.set(null);
      this.scanVersion++;
      this.job.set(null);
      this.installer.set({ phase: 'idle' });
    }
    this.removalPauses.clear();
    this.removalRemaining = 8000;
    this.removalNotice.set({ id, title, canRestore: result.canRestore });
    this.scheduleRemovalNotice();
  }

  holdRemovalNotice(reason: string, hold: boolean): void {
    if (hold) {
      if (!this.removalPauses.size) this.removalRemaining = Math.max(0, this.removalDeadline - Date.now());
      this.removalPauses.add(reason);
      clearTimeout(this.removalTimeout);
    } else {
      this.removalPauses.delete(reason);
      if (!this.removalPauses.size) this.scheduleRemovalNotice();
    }
  }

  async restoreRemovedGame(): Promise<void> {
    const notice = this.removalNotice();
    if (!notice?.canRestore || this.restoringGame()) return;
    this.restoringGame.set(true);
    this.holdRemovalNotice('restore', true);
    try {
      const game = await this.core.restoreGame(notice.id);
      this.games.update((games) => [...games.filter((entry) => entry.id !== game.id), game]);
      void this.loadSummaries([game]);
      if (this.removalNotice()?.id === notice.id) this.removalNotice.set({ ...notice, canRestore: false, restored: true });
    } catch (error) {
      if (this.removalNotice()?.id === notice.id) this.removalNotice.set({ ...notice, error: this.fail(error) });
    } finally {
      this.restoringGame.set(false);
      this.holdRemovalNotice('restore', false);
    }
  }

  private scheduleRemovalNotice(): void {
    clearTimeout(this.removalTimeout);
    this.removalDeadline = Date.now() + this.removalRemaining;
    this.removalTimeout = setTimeout(() => this.removalNotice.set(null), this.removalRemaining);
  }

  private async loadSummaries(games: GameInstall[]): Promise<void> {
    await Promise.all(
      games.map(async (g) => {
        let value: CompatibilityReport | null = null;
        try {
          value = await this.core.inspect(g.id);
        } catch {
          value = null;
        }
        if (this.games().some((game) => game.id === g.id)) this.summaries.update((m) => ({ ...m, [g.id]: value }));
      }),
    );
  }

  // --- Relatório ---
  private inspection = 0;

  async inspect(game: GameInstall, targetLang?: TranslationTarget): Promise<void> {
    const request = ++this.inspection;
    if (this.selected()?.id !== game.id) {
      this.project.set({ phase: 'idle' });
      this.existingProject.set({ phase: 'loading' });
      this.segments.set([]);
      this.window.set(null);
      this.scanVersion++;
      this.job.set(null);
      this.installer.set({ phase: 'idle' });
    }
    this.selected.set(game);
    const cached = targetLang ? undefined : this.summaries()[game.id];
    if (cached) {
      this.report.set({ phase: 'ready', data: cached });
      if (!this.createBlocker()) void this.checkExistingProject();
      return;
    }
    this.report.set({ phase: 'loading' });
    try {
      const data = await this.core.inspect(game.id, targetLang);
      if (this.selected()?.id !== game.id || request !== this.inspection) return;
      this.report.set({ phase: 'ready', data });
      if (!this.createBlocker()) void this.checkExistingProject();
      this.log(data.blockers.length ? 'warn' : 'info', 'log.inspected', { title: game.title, blockers: data.blockers.length });
    } catch (e) {
      if (this.selected()?.id === game.id && request === this.inspection) this.report.set({ phase: 'error', error: this.fail(e) });
    }
  }

  /** `null` quando pode criar; senão o código do primeiro bloqueio. */
  readonly createBlocker = computed<BfErrorCode | 'NO_ADAPTER' | null>(() => {
    const r = this.report().data;
    if (!r) return 'NO_ADAPTER';
    if (r.blockers[0]) return r.blockers[0].code;
    if (!r.adapterId) return 'NO_ADAPTER';
    return null;
  });

  async checkExistingProject(): Promise<void> {
    const game = this.selected();
    if (!game) return;
    const loading = { phase: 'loading' } as const;
    this.existingProject.set(loading);
    try {
      const data = await this.core.removeGamePreview(game.id);
      if (this.selected() === game && this.existingProject() === loading) this.existingProject.set({ phase: 'ready', data });
    } catch (error) {
      if (this.selected() === game && this.existingProject() === loading) {
        this.existingProject.set({ phase: 'error', error: this.fail(error) });
      }
    }
  }

  async createProject(requestedTarget?: string, sourceLang = 'en'): Promise<boolean> {
    const game = this.selected();
    const report = this.report().data;
    const preview = this.existingProject();
    if (!game || !report?.adapterId || this.createBlocker() || this.project().phase === 'loading' || preview.phase !== 'ready') {
      return false;
    }
    if (this.project().data) return true;
    const { hasProject, projectName, projectId, jobRunning } = preview.data;
    const target = hasProject
      ? this.existingProjectTarget()
      : TRANSLATION_TARGETS.find((language) => language === requestedTarget);
    if ((!target && !projectId) || jobRunning) return false;

    const loading = { phase: 'loading' } as const;
    this.project.set(loading);
    try {
      let data: ProjectManifest;
      if (projectId) {
        data = await this.core.openProject(projectId);
      } else if (target) {
        const ai = await this.core.aiSettings().catch(() => null);
        if (this.project() !== loading) return false;
        const provider = ai?.defaultProvider ?? (ai?.endpoint ? 'openai-compatible' : 'ollama');
        data = await this.core.createProject({
          gameId: game.id,
          adapterId: report.adapterId,
          name: hasProject && projectName ? projectName : `${game.title} ${target.toUpperCase()}`,
          sourceLang,
          targetLang: target,
          providerChain: [provider],
        });
      } else {
        return false;
      }
      if (this.project() !== loading) return false;
      this.existingProject.set({ phase: 'ready', data: { ...preview.data, hasProject: true, projectName: data.name, projectId: data.id } });
      this.project.set({ phase: 'ready', data });
      this.log('info', 'log.project', { name: data.name });
      void this.loadSegments(data.id);
      return true;
    } catch (e) {
      if (this.project() === loading) this.project.set({ phase: 'error', error: this.fail(e) });
      return false;
    }
  }

  openReportedProject(location: TranslationReportMatch, report: TranslationReport): void {
    ++this.inspection;
    if (this.project().data?.id !== location.project.id) {
      this.report.set({ phase: 'idle' });
      this.installer.set({ phase: 'idle' });
      this.job.set(null);
      this.segments.set([]);
      this.window.set(null);
      this.scanVersion++;
    }
    this.selected.set(location.game);
    this.project.set({ phase: 'ready', data: location.project });
    this.reportedIssue.set({ report, location });
    void this.loadSegments(location.project.id);
  }

  cancelWindow(): void { this.scanVersion++; }

  async loadWindow(query: SegmentQuery, key: string): Promise<void> {
    const projectId = this.project().data?.id;
    const before = this.window();
    const version = ++this.scanVersion;
    if (!before || !projectId || before.key === key) return;
    try {
      const page = await this.core.listSegmentsPage(projectId, query);
      if (version !== this.scanVersion || projectId !== this.project().data?.id) return;
      this.window.set({ key, total: page.total, files: page.files ?? before.files, counts: page.counts });
      this.segments.set(page.segments);
      this.segmentsPhase.set({ phase: 'ready' });
    } catch (error) {
      if (version === this.scanVersion) this.segmentsPhase.set({ phase: 'error', error: this.fail(error) });
    }
  }

  async loadSegments(projectId: string): Promise<void> {
    const loading = { phase: 'loading' } as const;
    this.segmentsPhase.set(loading);
    const current = () => this.project().data?.id === projectId && this.segmentsPhase() === loading;
    try {
      this.scanVersion++;
      const page = await this.core.listSegmentsPage(projectId, { limit: 500 });
      if (current()) {
        this.window.set(page.total > 500 ? { key: '', total: page.total, files: page.files ?? [], counts: page.counts } : null);
        this.segments.set(page.segments);
        this.segmentsPhase.set({ phase: 'ready' });
      }
    } catch (e) {
      if (current()) this.segmentsPhase.set({ phase: 'error', error: this.fail(e) });
    }
  }

  // --- Job ---
  async recoverJob(id: string): Promise<void> {
    if (this.jobAction() || this.job()?.state === 'running' || this.job()?.state === 'paused') return;
    this.jobAction.set(true);
    this.job.set(this.newJob(id, 'translate'));
    try {
      if (!(await this.core.resumeJob(id))) this.job.set(null);
    } catch (e) {
      this.job.set({ ...this.newJob(id, 'translate'), state: 'failed', error: this.fail(e) });
    } finally {
      this.jobAction.set(false);
    }
  }

  async translate(scope?: TranslationScope): Promise<void> {
    const project = this.project().data;
    if (!project || this.starting || this.job()?.state === 'running' || this.job()?.state === 'paused') return;
    this.starting = true;
    const prefix = project.id + ':';
    this.ignoredReviews.update((ignored) => new Set([...ignored].filter((key) => !key.startsWith(prefix))));
    this.jobAction.set(true);
    this.jobActionError.set(null);
    try {
      const id = scope ? await this.core.startJob(project.id, 'translate', scope) : await this.core.startJob(project.id, 'translate');
      if (this.job()?.id !== id) this.job.set(this.newJob(id, 'translate'));
    } catch (e) {
      this.job.set({ ...this.newJob('-', 'translate'), state: 'failed', error: this.fail(e) });
    } finally {
      this.starting = false;
      this.jobAction.set(false);
    }
  }

  async controlJob(action: 'pause' | 'resume' | 'cancel'): Promise<void> {
    const job = this.job();
    if (!job || this.jobAction()) return;
    this.jobAction.set(true);
    this.jobActionError.set(null);
    try {
      switch (action) {
        case 'pause':
          await this.core.pauseJob(job.id);
          break;
        case 'resume':
          this.job.set({ ...job, state: 'running' });
          if (!(await this.core.resumeJob(job.id)) && this.job()?.state === 'running') this.job.set(job);
          break;
        case 'cancel':
          if (await this.core.cancelJob(job.id)) {
            this.job.update((current) => current?.id === job.id && ['running', 'paused'].includes(current.state)
              ? { ...current, state: 'cancelled' } : current);
          }
          break;
      }
    } catch (error) {
      if (action === 'resume' && this.job()?.state === 'running') this.job.set(job);
      this.jobActionError.set(this.fail(error));
    } finally {
      this.jobAction.set(false);
    }
  }

  // --- Editor ---
  async editTarget(id: string, target: string): Promise<boolean> {
    const projectId = this.project().data?.id;
    if (!projectId || this.savingSegment()) return false;
    this.savingSegment.set(true);
    this.segmentError.set(null);
    try {
      const previous = this.segments().find(s => s.id === id);
      const { segment, issues } = await this.core.updateSegment(projectId, id, target, previous);
      if (this.project().data?.id === projectId) {
        if (previous && this.window()) {
          const current = this.window()!;
          const counts = { ...current.counts };
          counts[previous.status] = (counts[previous.status] ?? 1) - 1;
          counts[segment.status] = (counts[segment.status] ?? 0) + 1;
          this.window.set({ ...current, counts, key: 'changed' });
        }
        this.segments.update((all) => all.map((s) => s.id === id ? { ...segment, issues } : s));
      }
      return true;
    } catch (error) {
      this.segmentError.set(this.fail(error));
      return false;
    } finally {
      this.savingSegment.set(false);
    }
  }

  // --- Instalador ---
  async buildInstaller(outputTitle: string, meta?: InstallerMeta): Promise<string | null> {
    const project = this.project().data;
    if (!project) return null;
    const checking = { phase: 'loading' } as const;
    this.installer.set(checking);
    let outputDir: string | null = null;
    try {
      const result = await this.core.preflight(project.id);
      const issues = result.issues.filter((issue) => issue.severity === 'error');
      if (this.project().data?.id !== project.id || this.installer() !== checking) return null;
      if (issues.length > 0) {
        this.installer.set({ phase: 'error', error: 'VALIDATION_FAILED', issues });
        return null;
      }
      if (result.coverage && !result.coverage.complete) {
        this.installer.set({ phase: 'error', error: 'TRANSLATION_INCOMPLETE', pending: result.coverage });
        return null;
      }
      outputDir = await this.core.pickFolder(outputTitle);
      if (this.project().data?.id !== project.id || this.installer() !== checking) return null;
      if (outputDir === null) {
        this.installer.set({ phase: 'idle' });
        return null;
      }
      const r = await this.core.buildInstaller(project.id, outputDir, meta);
      if (this.installer() !== checking) return null;
      this.installer.set({ phase: 'ready', path: r.installerPath, sha256: r.sha256, ...(r.releasePath ? { releasePath: r.releasePath } : {}), ...(r.metadataPath ? { metadataPath: r.metadataPath } : {}) });
      this.log('info', 'log.installer', { path: r.installerPath });
    } catch (e) {
      if (this.installer() === checking) this.installer.set({ phase: 'error', error: this.fail(e) });
    }
    return outputDir;
  }

  async saveSettings(projectId: string, settings: ProjectSettings): Promise<ProjectManifest> {
    const manifest = await this.core.updateProjectSettings(projectId, settings);
    if (this.project().data?.id === projectId) this.project.set({ phase: 'ready', data: manifest });
    return manifest;
  }

  ignoreReview(segmentId: string): void {
    const projectId = this.project().data?.id;
    this.ignoredReviews.update((ignored) => new Set([...ignored, projectId + ':' + segmentId]));
  }

  restoreReviews(): void {
    const prefix = this.project().data?.id + ':';
    this.ignoredReviews.update((ignored) => new Set([...ignored].filter((key) => !key.startsWith(prefix))));
  }

  // --- Logs ---
  log(level: LogLevel, key: string, params: Record<string, string | number> = {}): void {
    const line: LogLine = { id: ++this.logSeq, at: new Date().toISOString().slice(11, 19), level, key, params };
    this.logs.update((l) => (l.length >= MAX_LOG ? [...l.slice(l.length - MAX_LOG + 1), line] : [...l, line]));
  }

  clearLogs(): void {
    this.logs.set([]);
  }

  // --- internos ---
  private newJob(id: string, kind: string): JobView {
    const providerId = this.project().data?.translation.providerChain[0];
    return { id, kind, state: 'running', progress: 0, batches: 0, ...(providerId ? { providerId } : {}) };
  }

  private fail(e: unknown): ErrorKey {
    const code: ErrorKey = e instanceof BfFailure ? e.error.code : 'UNKNOWN';
    this.log('error', 'log.error', { code });
    return code;
  }

  private onEvent(e: PipelineEvent): void {
    // Linha de log para todo evento, mesmo de jobs que a tela não acompanha.
    switch (e.type) {
      case 'job.started':
        this.log('info', 'log.job.started', { jobId: e.jobId, kind: e.kind });
        break;
      case 'job.progress':
        this.log('debug', 'log.job.progress', { jobId: e.jobId, pct: Math.round(e.progress * 100) });
        break;
      case 'batch.done':
        this.log('debug', 'log.batch.done', { jobId: e.jobId, batchId: e.batchId });
        break;
      case 'validation.issues':
        this.log('warn', 'log.validation', { jobId: e.jobId, n: e.count });
        break;
      case 'job.finished':
        this.log(e.ok ? 'info' : e.error?.code === 'CANCELLED' ? 'warn' : 'error', e.ok ? 'log.job.finished' : 'log.job.failed', {
          jobId: e.jobId,
          code: e.error?.code ?? '',
        });
        break;
    }

    let job = this.job();
    if (e.type === 'job.started' && this.starting && job?.id !== e.jobId) {
      job = this.newJob(e.jobId, e.kind);
      this.job.set(job);
    }
    if (!job || job.id !== e.jobId) return;
    if (job.state !== 'running') return;

    switch (e.type) {
      case 'stage.start':
        this.job.set({ ...job, stage: e.stage });
        break;
      case 'job.progress': {
        this.job.set({ ...job, progress: e.progress });
        break;
      }
      case 'translation.progress':
        this.job.set({ ...job, coverage: { ready: e.ready, total: e.total, deferred: e.deferred } });
        break;
      case 'provider.usage':
      case 'batch.done': {
        const usage = e.usage;
        this.job.set({
          ...job,
          batches: job.batches + (e.type === 'batch.done' ? 1 : 0),
          ...(usage ? {
            tokensIn: (job.tokensIn ?? 0) + usage.inputTokens,
            tokensOut: (job.tokensOut ?? 0) + usage.outputTokens,
            ...(usage.costUsd !== undefined ? { costUsd: (job.costUsd ?? 0) + usage.costUsd } : {}),
          } : {}),
        });
        break;
      }
      case 'job.finished':
        if (e.ok) {
          this.job.set({ ...job, state: 'finished', progress: 1 });
          // O core grava os segmentos durante o job: recarrega a grade com o que foi persistido.
          const projectId = this.project().data?.id;
          if (projectId) void this.loadSegments(projectId);
        }
        else if (e.error?.code === 'CANCELLED') {
          this.job.set({ ...job, state: e.error.hint === 'paused' ? 'paused' : 'cancelled' });
          const projectId = this.project().data?.id;
          if (projectId) void this.loadSegments(projectId);
        }
        else {
          const tempFolderBusy = e.error?.code === 'PROVIDER_UNAVAILABLE' && /\bEBUSY\b.*bf-agent-/i.test(e.error.message);
          this.job.set({
            ...job, state: e.error?.code === 'TRANSLATION_INCOMPLETE' ? 'partial' : 'failed',
            error: e.error?.code ?? 'UNKNOWN', ...(tempFolderBusy ? { tempFolderBusy } : {}),
          });
          const projectId = this.project().data?.id;
          if (projectId && job.coverage) void this.loadSegments(projectId);
        }
        break;
      default:
        break;
    }
  }
}
