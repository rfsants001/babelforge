import { Injectable, computed, inject, signal } from '@angular/core';
import type { BfErrorCode, CompatibilityReport, GameInstall, PipelineEvent, ProjectManifest, SegmentStatus } from '@babelforge/contracts';
import { BfFailure, CoreService, type EditorSegment, type InstallerMeta, type ProjectSettings } from './core.service';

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

export type JobState = 'running' | 'paused' | 'finished' | 'failed' | 'cancelled';
export interface JobView {
  id: string;
  kind: string;
  state: JobState;
  progress: number;
  stage?: string;
  batches: number;
  tokensIn: number;
  tokensOut: number;
  error?: ErrorKey;
}

export const STATUSES: readonly SegmentStatus[] = ['untranslated', 'draft', 'translated', 'reviewed', 'blocked', 'stale', 'orphaned'];

const MAX_LOG = 500;

/** Estado compartilhado do fluxo Biblioteca -> Relatório -> Projeto -> Editor -> Instalador. */
@Injectable({ providedIn: 'root' })
export class Workbench {
  private readonly core = inject(CoreService);

  readonly games = signal<GameInstall[]>([]);
  readonly library = signal<{ phase: Phase; error?: ErrorKey }>({ phase: 'idle' });
  /** Resumo de compatibilidade por jogo (engine/confiança/nível nos cards). `null` = falhou. */
  readonly summaries = signal<Record<string, CompatibilityReport | null>>({});
  readonly selected = signal<GameInstall | null>(null);
  readonly report = signal<{ phase: Phase; error?: ErrorKey; data?: CompatibilityReport }>({ phase: 'idle' });
  readonly project = signal<{ phase: Phase; error?: ErrorKey; data?: ProjectManifest }>({ phase: 'idle' });
  readonly segments = signal<EditorSegment[]>([]);
  readonly segmentsPhase = signal<{ phase: Phase; error?: ErrorKey }>({ phase: 'idle' });
  readonly job = signal<JobView | null>(null);
  readonly installer = signal<{ phase: Phase; error?: ErrorKey; path?: string; sha256?: string }>({ phase: 'idle' });
  readonly logs = signal<LogLine[]>([]);

  /** Contadores por status, derivados dos segmentos. */
  readonly counts = computed(() => {
    const c = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<SegmentStatus, number>;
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
  async loadLibrary(): Promise<void> {
    this.library.set({ phase: 'loading' });
    try {
      this.games.set(await this.core.scan());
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

  async removeGame(id: string, title: string, deleteProject: boolean): Promise<void> {
    const result = await this.core.removeGame(id, deleteProject);
    this.games.update((games) => games.filter((game) => game.id !== id));
    this.summaries.update(({ [id]: _removed, ...remaining }) => { void _removed; return remaining; });
    if (this.selected()?.id === id) {
      this.selected.set(null);
      this.report.set({ phase: 'idle' });
      this.project.set({ phase: 'idle' });
      this.segments.set([]);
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
  async inspect(game: GameInstall): Promise<void> {
    if (this.selected()?.id !== game.id) {
      this.project.set({ phase: 'idle' });
      this.segments.set([]);
      this.job.set(null);
      this.installer.set({ phase: 'idle' });
    }
    this.selected.set(game);
    const cached = this.summaries()[game.id];
    if (cached) {
      this.report.set({ phase: 'ready', data: cached });
      return;
    }
    this.report.set({ phase: 'loading' });
    try {
      const data = await this.core.inspect(game.id);
      if (this.selected()?.id !== game.id) return;
      this.report.set({ phase: 'ready', data });
      this.log(data.blockers.length ? 'warn' : 'info', 'log.inspected', { title: game.title, blockers: data.blockers.length });
    } catch (e) {
      if (this.selected()?.id === game.id) this.report.set({ phase: 'error', error: this.fail(e) });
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

  async createProject(): Promise<boolean> {
    const game = this.selected();
    const report = this.report().data;
    if (!game || !report?.adapterId || this.createBlocker()) return false;
    this.project.set({ phase: 'loading' });
    try {
      // A IA escolhida nas configurações; sem escolha, o servidor local (alias `ollama`), como antes.
      const ai = await this.core.aiSettings().catch(() => null);
      const provider = ai?.defaultProvider ?? (ai?.endpoint ? 'openai-compatible' : 'ollama');
      const data = await this.core.createProject({
        gameId: game.id,
        adapterId: report.adapterId,
        name: `${game.title} PT-BR`,
        sourceLang: 'en',
        targetLang: 'pt-BR',
        providerChain: [provider],
      });
      this.project.set({ phase: 'ready', data });
      this.log('info', 'log.project', { name: data.name });
      void this.loadSegments(data.id);
      return true;
    } catch (e) {
      this.project.set({ phase: 'error', error: this.fail(e) });
      return false;
    }
  }

  async loadSegments(projectId: string): Promise<void> {
    this.segmentsPhase.set({ phase: 'loading' });
    try {
      this.segments.set(await this.core.listSegments(projectId));
      this.segmentsPhase.set({ phase: 'ready' });
    } catch (e) {
      this.segmentsPhase.set({ phase: 'error', error: this.fail(e) });
    }
  }

  // --- Job ---
  async translate(): Promise<void> {
    const project = this.project().data;
    if (!project || this.starting || this.job()?.state === 'running' || this.job()?.state === 'paused') return;
    this.starting = true;
    const prefix = project.id + ':';
    this.ignoredReviews.update((ignored) => new Set([...ignored].filter((key) => !key.startsWith(prefix))));
    this.jobAction.set(true);
    this.jobActionError.set(null);
    try {
      const id = await this.core.startJob(project.id, 'translate');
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
      const { segment, issues } = await this.core.updateSegment(projectId, id, target);
      if (this.project().data?.id === projectId) {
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
    // A pasta de saída também precisa vir do diálogo nativo.
    let outputDir: string | null;
    try {
      outputDir = await this.core.pickFolder(outputTitle);
    } catch (e) {
      this.installer.set({ phase: 'error', error: this.fail(e) });
      return null;
    }
    if (outputDir === null) return null;
    this.installer.set({ phase: 'loading' });
    try {
      const r = await this.core.buildInstaller(project.id, outputDir, meta);
      this.installer.set({ phase: 'ready', path: r.installerPath, sha256: r.sha256 });
      this.log('info', 'log.installer', { path: r.installerPath });
    } catch (e) {
      this.installer.set({ phase: 'error', error: this.fail(e) });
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
    return { id, kind, state: 'running', progress: 0, batches: 0, tokensIn: 0, tokensOut: 0 };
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
      case 'batch.done':
        this.job.set({
          ...job,
          batches: job.batches + 1,
          tokensIn: job.tokensIn + (e.usage?.inputTokens ?? 0),
          tokensOut: job.tokensOut + (e.usage?.outputTokens ?? 0),
        });
        break;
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
        else this.job.set({ ...job, state: 'failed', error: e.error?.code ?? 'UNKNOWN' });
        break;
      default:
        break;
    }
  }
}
