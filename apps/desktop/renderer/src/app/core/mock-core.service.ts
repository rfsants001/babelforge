import type { TranslationInstallState, TranslationPlan, TranslationReport, TranslationReportMatch } from '@babelforge/contracts';
import { Injectable } from '@angular/core';
import type { AiSettingsView, BfError, CompatibilityReport, GameInstall, GameRemovalInfo, PipelineEvent, ProjectManifest, ProviderStatus, ValidationIssue } from '@babelforge/contracts';
import { BfFailure, CoreService, type AiSettingsUpdate, type EditorSegment, type GlossaryEntry, type GlossaryState, type ProjectSettings, type NewProject, type SegmentQuery, type SegmentsPage } from './core.service';
import { checkTarget, generateSegments } from './segments';

const NOW = '2026-12-06T12:00:00.000Z';

export const MOCK_GAMES: GameInstall[] = [
  { id: 'steam:1000001', store: 'steam', title: 'Fixture Quest', installDir: '/games/Fixture Quest', executables: ['Game.exe'], sizeBytes: 123_456_789, detectedAt: NOW },
  { id: 'gog:2048', store: 'gog', title: 'Iron Orchard', installDir: '/games/Iron Orchard', executables: ['IronOrchard.exe'], sizeBytes: 8_765_432_100, detectedAt: NOW },
];

export const OK_REPORT: CompatibilityReport = {
  gameId: 'steam:1000001',
  adapterId: 'fixture-json',
  engine: {
    engine: 'fixture-json',
    confidence: 0.95,
    evidences: [
      { kind: 'file', path: 'data/strings.json', detail: 'known key layout', weight: 0.6 },
      { kind: 'dir', path: 'data/', weight: 0.35 },
    ],
  },
  protection: { encrypted: [], anticheat: [], signed: [], verdict: 'clear' },
  level: 'L2',
  strategy: 'overlay-new-files',
  estimatedSegments: 1200,
  estimatedChars: 48_000,
  blockers: [],
  warnings: ['mock data'],
};

export const BLOCKED_REPORT: CompatibilityReport = {
  gameId: 'gog:2048',
  adapterId: null,
  engine: { engine: 'unknown', confidence: 0.2, evidences: [] },
  protection: { encrypted: [], anticheat: [{ kind: 'dir', path: 'EasyAntiCheat/', weight: 0.9 }], signed: [], verdict: 'blocked' },
  level: null,
  strategy: null,
  blockers: [{ code: 'PROTECTED_ANTICHEAT', message: 'Easy Anti-Cheat detected' }],
  warnings: [],
};

/** Core falso do renderer para testes. Não depende de `window.bf`; eventos são disparados à mão via `emit`. */
@Injectable()
export class MockCoreService extends CoreService {
  /** Próxima chamada rejeita com este erro (uma vez). */
  failNext: BfError | null = null;
  segmentCount = 300;
  readonly calls: string[] = [];
  private listeners = new Set<(e: PipelineEvent) => void>();

  emit(event: PipelineEvent): void {
    for (const l of this.listeners) l(event);
  }

  private async enter(name: string): Promise<void> {
    this.calls.push(name);
    await Promise.resolve();
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      throw new BfFailure(error);
    }
  }

  async scan(): Promise<GameInstall[]> {
    await this.enter('scan');
    return MOCK_GAMES;
  }
  async addFolder(path: string): Promise<GameInstall> {
    await this.enter('addFolder');
    return { id: 'manual:abc', store: 'manual', title: 'Manual game', installDir: path, executables: [], detectedAt: NOW };
  }
  installedTranslations: TranslationInstallState = { installed: [], recoveryRequired: false, busy: false };
  async translationStatus(): Promise<TranslationInstallState> {
    await this.enter('translationStatus');
    return this.installedTranslations;
  }
  async updateInstalledTranslation(): Promise<TranslationInstallState> {
    await this.enter('updateInstalledTranslation');
    return this.installedTranslations;
  }
  async restoreInstalledTranslation(_gameId: string, patchId: string): Promise<TranslationInstallState> {
    await this.enter('restoreInstalledTranslation');
    this.installedTranslations = { ...this.installedTranslations,
      installed: this.installedTranslations.installed.filter((item) => item.patchId !== patchId) };
    return this.installedTranslations;
  }
  async locateReport(report: TranslationReport): Promise<TranslationReportMatch> {
    await this.enter('locateReport');
    return {
      project: await this.openProject(report.patchId),
      game: MOCK_GAMES[0]!,
      match: report.segmentId ? 'exact' : 'not-found',
      ...(report.segmentId ? { segmentId: report.segmentId } : {}),
      ...(report.query ? { query: report.query } : {}),
    };
  }

  async removeGamePreview(gameId: string): Promise<GameRemovalInfo> {
    await this.enter('removeGamePreview');
    const game = MOCK_GAMES.find((g) => g.id === gameId);
    const first = gameId === 'steam:1000001';
    return { gameId, title: game?.title ?? gameId, hasProject: first, ...(first ? { projectName: 'Fixture PT-BR' } : {}), patchInstalled: first, jobRunning: false };
  }
  async removeGame(_gameId: string, deleteProject = false): Promise<{ projectDeleted: boolean; canRestore: boolean }> {
    await this.enter('removeGame');
    return { projectDeleted: deleteProject, canRestore: !deleteProject };
  }
  async restoreGame(gameId: string): Promise<GameInstall> {
    await this.enter('restoreGame');
    return MOCK_GAMES.find((g) => g.id === gameId) ?? MOCK_GAMES[0]!;
  }
  async inspect(gameId: string): Promise<CompatibilityReport> {
    await this.enter('inspect');
    return gameId === 'gog:2048' ? BLOCKED_REPORT : { ...OK_REPORT, gameId };
  }
  async openProject(projectId: string): Promise<ProjectManifest> {
    const manifest = await this.createProject({
      gameId: 'steam:1000001', adapterId: 'fixture-json', name: 'Fixture PT-BR',
      sourceLang: 'en', targetLang: 'pt-BR', providerChain: [this.ai.defaultProvider ?? 'ollama'],
    });
    return { ...manifest, id: projectId };
  }
  async createProject(req: NewProject): Promise<ProjectManifest> {
    await this.enter('createProject');
    return {
      schemaVersion: 1,
      id: '01JZ0000000000000000000000',
      name: req.name,
      gameId: req.gameId,
      gameTitle: 'Fixture Quest',
      adapterId: req.adapterId,
      adapterVersion: '0.0.0',
      languages: { source: req.sourceLang, target: req.targetLang },
      baseline: { files: {} },
      translation: { providerChain: req.providerChain, batchSize: 40, maxRetries: 2 },
      credits: { authors: [], translationLicense: 'CC-BY-4.0' },
      createdAt: NOW,
      updatedAt: NOW,
    } as ProjectManifest;
  }
  async exportProject() { return { path: '/demo/export' }; }
  async importProject() { return { applicable: 0, conflicts: 0, skipped: 0, glossaryAdded: 0 }; }
  async suggestSegment() { return {}; }
  async projectUsage() {
    return { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: null, reserved: 0, unmeasured: 0, uncertain: 0, limit: null, remaining: null };
  }
  async planProject(): Promise<TranslationPlan> { return { detected: 0, reused: 0, new: 0, changed: 0, removed: 0, pending: 0, selected: 0, estimatedInput: 0, estimatedOutput: 0, categories: [] }; }
  async refreshProject(): Promise<TranslationPlan> { return this.planProject(); }

  async recoverableJob(): Promise<string | null> { return null; }
  async startJob(): Promise<string> {
    await this.enter('startJob');
    return 'job-1';
  }
  async cancelJob(jobId: string): Promise<boolean> {
    await this.enter('cancelJob');
    this.emit({ type: 'job.finished', jobId, ok: false, error: { code: 'CANCELLED', message: 'cancelled' } });
    return true;
  }
  async pauseJob(jobId: string): Promise<boolean> {
    await this.enter('pauseJob');
    this.emit({ type: 'job.finished', jobId, ok: false, error: { code: 'CANCELLED', message: 'paused', hint: 'paused' } });
    return true;
  }
  async resumeJob(): Promise<boolean> {
    await this.enter('resumeJob');
    return true;
  }
  async pickFolder(): Promise<string | null> {
    this.calls.push('pickFolder');
    return '/mock/picked';
  }
  glossary: GlossaryEntry[] = [];
  glossarySuggestions: GlossaryEntry[] = [];
  reviewer: string | undefined;
  async updateProjectSettings(_projectId: string, settings: ProjectSettings): Promise<ProjectManifest> {
    await this.enter('updateProjectSettings');
    if (settings.reviewer !== undefined) this.reviewer = settings.reviewer ?? undefined;
    const base = await this.createProject({ gameId: 'steam:1', adapterId: 'fixture-json', name: 'Mock', sourceLang: 'en', targetLang: 'pt-BR', providerChain: [settings.translator ?? 'ollama'] });
    return {
      ...base,
      translation: { ...base.translation, ...(this.reviewer ? { reviewer: this.reviewer } : {}), ...(settings.styleGuide !== undefined ? { styleGuide: settings.styleGuide } : {}) },
    };
  }
  ai: AiSettingsView = {
    endpoint: null,
    defaultProvider: null,
    providers: [
      { id: 'openai-compatible', kind: 'endpoint', configured: false },
      { id: 'claude-code', kind: 'cli-agent', configured: true },
      { id: 'codex', kind: 'cli-agent', configured: true },
    ],
    canStoreSecrets: true,
  };
  mockModels = ['qwen2.5:7b', 'llama3.1:8b'];
  async aiSettings(): Promise<AiSettingsView> {
    await this.enter('aiSettings');
    return this.ai;
  }
  async saveAiSettings(req: AiSettingsUpdate): Promise<AiSettingsView> {
    await this.enter('saveAiSettings');
    const endpoint =
      req.endpoint === undefined
        ? this.ai.endpoint
        : req.endpoint === null
          ? null
          : {
              baseUrl: req.endpoint.baseUrl,
              model: req.endpoint.model,
              hasApiKey: req.endpoint.apiKey !== undefined || (!req.endpoint.clearApiKey && (this.ai.endpoint?.hasApiKey ?? false)),
              local: /localhost|127\.0\.0\.1/.test(req.endpoint.baseUrl),
            };
    this.ai = {
      ...this.ai,
      endpoint,
      ...(req.cliModels ? { cliModels: { ...this.ai.cliModels, ...req.cliModels } } : {}),
      defaultProvider: req.defaultProvider === undefined ? this.ai.defaultProvider : req.defaultProvider,
      providers: this.ai.providers.map((p) => (p.kind === 'endpoint' ? { ...p, configured: endpoint !== null } : p)),
    };
    return this.ai;
  }
  async listModels(): Promise<string[]> {
    await this.enter('listModels');
    return this.mockModels;
  }
  async listGlossary(): Promise<GlossaryState> {
    await this.enter('listGlossary');
    return { glossary: this.glossary, suggestions: this.glossarySuggestions, ...(this.glossarySuggestions.length ? { suggestedBy: 'mock' } : {}) };
  }
  async suggestGlossary(): Promise<{ candidates: number; suggestions: GlossaryEntry[] }> {
    await this.enter('suggestGlossary');
    this.glossarySuggestions = [
      { term: 'Velmora', kind: 'place', caseSensitive: true },
      { term: 'writ', translation: 'salvo-conduto', kind: 'item', caseSensitive: false },
    ];
    return { candidates: 2, suggestions: this.glossarySuggestions };
  }
  async acceptGlossary(_projectId: string, terms?: string[]): Promise<{ added: GlossaryEntry[]; remaining: number }> {
    await this.enter('acceptGlossary');
    const want = terms ? new Set(terms) : undefined;
    const added = this.glossarySuggestions.filter((s) => !want || want.has(s.term));
    this.glossary = [...this.glossary, ...added];
    this.glossarySuggestions = this.glossarySuggestions.filter((s) => !added.includes(s));
    return { added, remaining: this.glossarySuggestions.length };
  }
  async saveGlossary(_projectId: string, entries: GlossaryEntry[]): Promise<GlossaryEntry[]> {
    await this.enter('saveGlossary');
    this.glossary = entries;
    return entries;
  }
  /** Os testes trocam para simular IA fora do ar ou modelo não baixado. */
  providerState: ProviderStatus['status'] = 'ready';
  async providerStatus(providerId: string): Promise<ProviderStatus> {
    await this.enter('providerStatus');
    return this.providerState === 'unconfigured' || this.providerState === 'unreachable'
      ? { providerId, status: this.providerState }
      : { providerId, model: 'mock-1', status: this.providerState };
  }
  async validate(): Promise<ValidationIssue[]> {
    await this.enter('validate');
    return [];
  }
  async buildTestPatch(_projectId: string, outputDir: string) {
    await this.enter('buildTestPatch');
    return { installerPath: outputDir + '/TEST.exe', segments: 1, total: 1 };
  }
  async buildInstaller(_projectId: string, outputDir: string) {
    await this.enter('buildInstaller');
    return { installerPath: `${outputDir}/installer-mock.exe`, sha256: 'a'.repeat(64) };
  }
  async listSegments(): Promise<EditorSegment[]> {
    await this.enter('listSegments');
    return generateSegments(this.segmentCount);
  }
  async listSegmentsPage(_projectId: string, query: SegmentQuery = {}): Promise<SegmentsPage> {
    await this.enter('listSegmentsPage');
    const all = generateSegments(this.segmentCount);
    const q = query.search?.toLowerCase();
    const hits = all.filter((s) => (query.status === undefined || s.status === query.status) && (q === undefined || s.source.toLowerCase().includes(q)));
    const offset = query.offset ?? 0;
    return { total: hits.length, offset, segments: hits.slice(offset, offset + (query.limit ?? 100)), counts: { untranslated: all.length } };
  }
  async updateSegment(_projectId: string, segmentId: string, target: string): Promise<{ segment: EditorSegment; issues: ValidationIssue[] }> {
    await this.enter('updateSegment');
    const base = generateSegments(this.segmentCount).find((s) => s.id === segmentId) ?? generateSegments(1)[0]!;
    const issues = checkTarget(base.source, target).map((issue) => ({ ...issue, segmentId, message: issue.rule }));
    return { segment: { ...base, target, status: 'reviewed' }, issues };
  }
  onPipeline(cb: (event: PipelineEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
}
