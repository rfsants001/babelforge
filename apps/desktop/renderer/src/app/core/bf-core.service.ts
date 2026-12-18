import { Injectable, inject } from '@angular/core';
import type { IpcChannel, IpcRequest, IpcResponse, PipelineEvent, ProjectManifest, SegmentView } from '@babelforge/contracts';
import { BfApiService } from '../bf-api.service';
import {
  BfFailure,
  CoreService,
  type AiSettingsUpdate,
  type EditorSegment,
  type GlossaryEntry,
  type InstallerMeta,
  type ProjectSettings,
  type NewProject,
  type SegmentQuery,
  type SegmentsPage,
} from './core.service';

/** Mesmo teto do contrato (`SEGMENTS_MAX_PAGE`), sem importar valores de zod no bundle. */
const PAGE = 500;

function toEditor(s: SegmentView): EditorSegment {
  return {
    id: s.id,
    source: s.source,
    ...(s.sourceHash !== undefined ? { sourceHash: s.sourceHash } : {}),
    ...(s.category !== undefined ? { category: s.category } : {}),
    ...(s.scene !== undefined ? { scene: s.scene } : {}),
    ...(s.previousSource !== undefined ? { previousSource: s.previousSource } : {}),
    ...(s.history !== undefined ? { history: s.history } : {}),
    target: s.target,
    status: s.status,
    file: s.file,
    ...(s.speaker !== undefined ? { speaker: s.speaker } : {}),
    ...(s.issues !== undefined ? { issues: s.issues } : {}),
  };
}

/** Implementação de produção: cada chamada vira um canal IPC do contrato (`window.bf`). */
@Injectable()
export class BfCoreService extends CoreService {
  private readonly api = inject(BfApiService);
  private readonly manifests = new Map<string, ProjectManifest>();

  private async call<C extends IpcChannel>(channel: C, req: IpcRequest<C>): Promise<Extract<IpcResponse<C>, { ok: true }>['value']> {
    const res = (await this.api.invoke(channel, req)) as { ok: boolean; value?: unknown; error?: ConstructorParameters<typeof BfFailure>[0] };
    if (!res.ok) throw new BfFailure(res.error!);
    return res.value as Extract<IpcResponse<C>, { ok: true }>['value'];
  }

  translationStatus(gameId: string, verify = false) {
    return this.call('library.translationStatus', { gameId, verify });
  }

  updateInstalledTranslation(gameId: string, patchId: string) {
    return this.call('library.updateTranslation', { gameId, patchId });
  }

  restoreInstalledTranslation(gameId: string, patchId: string) {
    return this.call('library.restoreTranslation', { gameId, patchId });
  }

  async locateReport({ patchId, segmentId, sourceHash, query }: Parameters<CoreService['locateReport']>[0]) {
    const found = await this.call('report.locate', { patchId, segmentId, sourceHash, query });
    this.manifests.set(found.project.id, found.project);
    return found;
  }

  async scan(recover = false, onRecovery?: (info: { recovered: number; unresolved: number | null }) => void) {
    const response = await this.call('library.scan', recover ? { recover } : {});
    if (response.recovery) onRecovery?.(response.recovery);
    return response.games;
  }
  addFolder(path: string) {
    return this.call('library.addManual', { path });
  }
  removeGamePreview(gameId: string) {
    return this.call('library.removePreview', { gameId });
  }
  removeGame(gameId: string, deleteProject = false, clearLegacyCache = false) {
    return this.call('library.remove', { gameId, deleteProject, ...(clearLegacyCache ? { clearLegacyCache } : {}) });
  }
  restoreGame(gameId: string) {
    return this.call('library.restore', { gameId });
  }
  inspect(gameId: string, targetLang?: string) {
    return this.call('project.inspect', { gameId, targetLang });
  }
  async openProject(projectId: string) {
    const manifest = await this.call('project.open', { projectId });
    this.manifests.set(manifest.id, manifest);
    return manifest;
  }
  async createProject(req: NewProject) {
    const manifest = await this.call('project.create', req);
    this.manifests.set(manifest.id, manifest);
    return manifest;
  }
  async exportProject(projectId: string, outputDir: string, format: Parameters<CoreService['exportProject']>[2]) {
    return this.call('project.export', { projectId, outputDir, format });
  }
  async importProject(projectId: string, document: Parameters<CoreService['importProject']>[1], apply: boolean) {
    return this.call('project.import', { projectId, document, apply });
  }
  async suggestSegment(projectId: string, segmentId: string, aiPreview?: string) {
    return this.call('segments.suggest', { projectId, segmentId, ...(aiPreview ? { aiPreview } : {}) });
  }
  async planProject(projectId: string, scope?: Parameters<CoreService['planProject']>[1]) {
    return this.call('project.plan', { projectId, ...(scope ? { scope } : {}) });
  }
  async refreshProject(projectId: string) {
    return this.call('project.refresh', { projectId });
  }
  async recoverableJob(projectId: string) {
    return (await this.call('job.recoverable', { projectId })).jobId;
  }
  async startJob(projectId: string, kind: Parameters<CoreService['startJob']>[1], scope?: Parameters<CoreService['startJob']>[2]) {
    return (await this.call('job.start', { projectId, kind, ...(scope ? { scope } : {}) })).jobId;
  }
  async cancelJob(jobId: string) {
    return (await this.call('job.cancel', { jobId })).cancelled;
  }
  async pauseJob(jobId: string) {
    return (await this.call('job.pause', { jobId })).paused;
  }
  async resumeJob(jobId: string) {
    return (await this.call('job.resume', { jobId })).resumed;
  }
  async pickFolder(title?: string) {
    return (await this.call('dialog.pickFolder', title !== undefined ? { title } : {})).path;
  }
  updateProjectSettings(projectId: string, settings: ProjectSettings) {
    return this.call('project.updateSettings', { projectId, ...settings });
  }
  aiSettings() {
    return this.call('settings.ai.get', {});
  }
  saveAiSettings(req: AiSettingsUpdate) {
    return this.call('settings.ai.save', req);
  }
  async listModels(baseUrl?: string) {
    return (await this.call('provider.models', baseUrl !== undefined ? { baseUrl } : {})).models;
  }
  listGlossary(projectId: string) {
    return this.call('glossary.list', { projectId });
  }
  suggestGlossary(projectId: string, providerId: string) {
    return this.call('glossary.suggest', { projectId, providerId });
  }
  acceptGlossary(projectId: string, terms?: string[]) {
    return this.call('glossary.accept', { projectId, ...(terms ? { terms } : {}) });
  }
  async saveGlossary(projectId: string, entries: GlossaryEntry[]) {
    return (await this.call('glossary.save', { projectId, entries })).glossary;
  }
  override projectUsage(projectId: string, limit?: number | null, acknowledge?: boolean) {
    return this.call('project.usage', { projectId, limit, acknowledge });
  }
  providerStatus(providerId: string, probe = false) {
    return this.call('provider.status', { providerId, ...(probe ? { probe: true } : {}) });
  }
  override preflight(projectId: string) {
    return this.call('validation.list', { projectId });
  }
  async validate(projectId: string) {
    return (await this.call('validation.list', { projectId })).issues;
  }
  buildTestPatch(projectId: string, outputDir: string, category?: Parameters<CoreService['buildTestPatch']>[2]) {
    return this.call('installer.testPatch', { projectId, outputDir, category });
  }
  buildInstaller(projectId: string, outputDir: string, meta?: InstallerMeta) {
    return this.call('installer.build', { projectId, outputDir, ...(meta ?? this.defaultMeta(projectId)) });
  }

  /** Quando a tela não informa metadados, usa o que o projeto já declara. */
  private defaultMeta(projectId: string): InstallerMeta {
    const m = this.manifests.get(projectId);
    const authors = m?.credits.authors.filter((a) => a.trim() !== '') ?? [];
    return {
      title: m?.name ?? 'Babelforge translation',
      authors: authors.length > 0 ? authors : ['Babelforge'],
      license: m?.credits.translationLicense ?? 'CC-BY-4.0',
    };
  }

  async listSegmentsPage(projectId: string, query: SegmentQuery = {}): Promise<SegmentsPage> {
    const r = await this.call('segments.list', {
      projectId,
      offset: query.offset ?? 0,
      limit: query.limit ?? 100,
      ...(query.status !== undefined ? { status: query.status } : {}),
      search: query.search, blockingOnly: query.blockingOnly, category: query.category,
      file: query.file, exact: query.exact, review: query.review,
    });
    return { total: r.total, offset: r.offset, counts: r.counts, ...(r.files ? { files: r.files } : {}), segments: r.segments.map(toEditor) };
  }

  async listSegments(projectId: string): Promise<EditorSegment[]> {
    const out: EditorSegment[] = [];
    for (;;) {
      const page = await this.listSegmentsPage(projectId, { offset: out.length, limit: PAGE });
      out.push(...page.segments);
      if (page.segments.length === 0 || out.length >= page.total) return out;
    }
  }

  async updateSegment(projectId: string, segmentId: string, target: string, previous?: EditorSegment) {
    const r = await this.call('segments.update', { projectId, segmentId, target,
      ...(previous ? { expectedTarget: previous.target, expectedSourceHash: previous.sourceHash } : {}) });
    return { segment: toEditor(r.segment), issues: r.issues };
  }

  onPipeline(cb: (event: PipelineEvent) => void): () => void {
    return this.api.on('pipeline', (payload) => {
      // O main já valida o evento com o schema Zod; aqui só o formato mínimo (sem zod no bundle).
      if (typeof payload === 'object' && payload !== null && typeof (payload as { type?: unknown }).type === 'string') {
        cb(payload as PipelineEvent);
      }
    });
  }
}
