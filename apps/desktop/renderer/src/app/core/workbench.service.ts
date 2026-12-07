import { Injectable, computed, inject, signal } from '@angular/core';
import type { BfErrorCode, CompatibilityReport, GameInstall, PipelineEvent, ProjectManifest, SegmentStatus } from '@babelforge/contracts';
import { BfFailure, CoreService, type EditorSegment } from './core.service';
import { applyTranslation, checkTarget } from './segments';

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
  private buffered: PipelineEvent[] = [];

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

  private async loadSummaries(games: GameInstall[]): Promise<void> {
    await Promise.all(
      games.map(async (g) => {
        let value: CompatibilityReport | null = null;
        try {
          value = await this.core.inspect(g.id);
        } catch {
          value = null;
        }
        this.summaries.update((m) => ({ ...m, [g.id]: value }));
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
      this.report.set({ phase: 'ready', data });
      this.log(data.blockers.length ? 'warn' : 'info', 'log.inspected', { title: game.title, blockers: data.blockers.length });
    } catch (e) {
      this.report.set({ phase: 'error', error: this.fail(e) });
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
      const data = await this.core.createProject({
        gameId: game.id,
        adapterId: report.adapterId,
        name: `${game.title} PT-BR`,
        sourceLang: 'en',
        targetLang: 'pt-BR',
        providerChain: ['ollama'],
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
    if (!project) return;
    this.starting = true;
    this.buffered = [];
    try {
      const id = await this.core.startJob(project.id, 'translate');
      if (this.job()?.id !== id) this.job.set(this.newJob(id, 'translate'));
    } catch (e) {
      this.job.set({ ...this.newJob('-', 'translate'), state: 'failed', error: this.fail(e) });
    } finally {
      this.starting = false;
    }
  }

  /** O contrato não tem pause/resume: pausar segura a exibição e o replay acontece ao retomar. */
  pause(): void {
    this.job.update((j) => (j && j.state === 'running' ? { ...j, state: 'paused' } : j));
  }

  resume(): void {
    const j = this.job();
    if (!j || j.state !== 'paused') return;
    this.job.set({ ...j, state: 'running' });
    const pending = this.buffered;
    this.buffered = [];
    for (const e of pending) this.onEvent(e);
  }

  async cancel(): Promise<void> {
    const j = this.job();
    if (!j || (j.state !== 'running' && j.state !== 'paused')) return;
    try {
      await this.core.cancelJob(j.id);
      this.buffered = [];
      this.job.update((x) => (x && x.state !== 'cancelled' ? { ...x, state: 'cancelled' } : x));
    } catch (e) {
      this.fail(e);
    }
  }

  // --- Editor ---
  editTarget(id: string, target: string): void {
    this.segments.update((all) =>
      all.map((s) => (s.id === id ? { ...s, target, status: target.trim() === '' ? 'untranslated' : s.status === 'reviewed' || s.status === 'translated' ? 'draft' : s.status === 'untranslated' ? 'draft' : s.status } : s)),
    );
    const seg = this.segments().find((s) => s.id === id);
    if (seg && checkTarget(seg.source, seg.target).some((i) => i.severity === 'error')) {
      this.log('warn', 'log.issue', { id });
    }
  }

  // --- Instalador ---
  async buildInstaller(outputTitle: string): Promise<string | null> {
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
      const r = await this.core.buildInstaller(project.id, outputDir);
      this.installer.set({ phase: 'ready', path: r.installerPath, sha256: r.sha256 });
      this.log('info', 'log.installer', { path: r.installerPath });
    } catch (e) {
      this.installer.set({ phase: 'error', error: this.fail(e) });
    }
    return outputDir;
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
    if (e.type === 'job.started' && this.starting && !job) {
      job = this.newJob(e.jobId, e.kind);
      this.job.set(job);
    }
    if (!job || job.id !== e.jobId) return;
    if (job.state === 'paused') {
      this.buffered.push(e);
      return;
    }
    if (job.state !== 'running') return;

    switch (e.type) {
      case 'job.progress': {
        this.job.set({ ...job, progress: e.progress });
        this.segments.update((s) => applyTranslation(s, Math.floor(e.progress * s.length)));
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
        else if (e.error?.code === 'CANCELLED') this.job.set({ ...job, state: 'cancelled' });
        else this.job.set({ ...job, state: 'failed', error: e.error?.code ?? 'UNKNOWN' });
        break;
      default:
        break;
    }
  }
}
