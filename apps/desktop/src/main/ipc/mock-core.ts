import type { AiSettingsView, GameInstall, GlossaryEntry, PipelineEvent, ProjectManifest, RetroProject, SegmentView } from '@babelforge/contracts';
import type { HandlerMap } from './router.js';

/**
 * Core falso (dados coerentes com os contratos) até a T-035b ligar o core real.
 * Nada aqui toca disco, rede ou o jogo.
 */
const NOW = '2026-12-06T12:00:00.000Z';
const SHA = 'a'.repeat(64);

const MOCK_RETRO: RetroProject = {
  id: SHA, title: 'Fixture Cartridge', image: {
    platform: 'megadrive', format: 'genesis-bin', name: 'fixture.md', bytes: 32768, sha256: SHA, patch: 'bps',
  },
  sourceLanguage: 'en', targetLanguage: 'pt-BR', encoding: 'ascii', total: 1, translated: 0,
  segments: [{ id: 'start', source: 'Start', target: null, maxBytes: 16 }],
};

const MOCK_GAME: GameInstall = {
  id: 'steam:1000001',
  store: 'steam',
  title: 'Fixture Quest (mock)',
  installDir: '/mock/steam/Fixture Quest',
  executables: ['FixtureGame.exe'],
  sizeBytes: 123_456_789,
  detectedAt: NOW,
};

const MOCK_GAMES: GameInstall[] = [
  MOCK_GAME,
  {
    id: 'epic:lanternfall',
    store: 'epic',
    title: 'Lanternfall (mock)',
    installDir: '/mock/epic/Lanternfall',
    executables: ['Game.exe'],
    sizeBytes: 2_345_678_901,
    detectedAt: NOW,
  },
  {
    id: 'gog:2048',
    store: 'gog',
    title: 'Iron Orchard (mock)',
    installDir: '/mock/gog/Iron Orchard',
    executables: ['IronOrchard.exe'],
    sizeBytes: 8_765_432_100,
    detectedAt: NOW,
  },
];

const MOCK_PROJECT: ProjectManifest = {
  schemaVersion: 1,
  id: '01JZ0000000000000000000000',
  name: 'Fixture Quest PT-BR (mock)',
  gameId: MOCK_GAME.id,
  gameTitle: MOCK_GAME.title,
  adapterId: 'fixture-json',
  adapterVersion: '0.0.0',
  languages: { source: 'en', target: 'pt-BR' },
  baseline: { files: {} },
  translation: { providerChain: ['ollama'], batchSize: 40, maxRetries: 2 },
  credits: { authors: ['Mock'], translationLicense: 'CC-BY-4.0' },
  createdAt: NOW,
  updatedAt: NOW,
};

const MOCK_SEGMENTS: SegmentView[] = Array.from({ length: 60 }, (_, i) => ({
  id: `strings:line-${i + 1}`,
  source: `Mock line ${i + 1}, {player}.`,
  target: '',
  status: 'untranslated' as const,
  file: 'data/strings.json',
}));

const MOCK_AI: AiSettingsView = {
  endpoint: { baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b', hasApiKey: false, local: true },
  defaultProvider: 'openai-compatible',
  providers: [
    { id: 'openai-compatible', kind: 'endpoint', configured: true },
    { id: 'claude-code', kind: 'cli-agent', configured: true },
    { id: 'codex', kind: 'cli-agent', configured: true },
  ],
  canStoreSecrets: true,
};

export type EmitEvent = (event: 'pipeline', payload: PipelineEvent) => void;

export class MockCoreService {
  private jobSeq = 0;
  private glossary: GlossaryEntry[] = [];
  private suggestions: GlossaryEntry[] = [];
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly emit: EmitEvent = () => undefined) {}

  readonly handlers: HandlerMap = {
    'retro.pickPs3': () => ({ ok: true, value: null }),
    'retro.pickImage': () => ({ ok: true, value: { selection: '00000000-0000-4000-8000-000000000000', image: MOCK_RETRO.image } }),
    'retro.profileTemplate': () => ({ ok: true, value: null }),
    'retro.importProfile': () => ({ ok: true, value: MOCK_RETRO }),
    'retro.list': () => ({ ok: true, value: [MOCK_RETRO] }),
    'retro.get': () => ({ ok: true, value: MOCK_RETRO }),
    'retro.translateBatch': () => ({ ok: true, value: { project: MOCK_RETRO, next: null } }),
    'retro.edit': () => ({ ok: true, value: MOCK_RETRO }),
    'retro.export': () => ({ ok: true, value: null }),
    'retro.launch': () => ({ ok: true, value: false }),
    'library.scan': () => ({ ok: true, value: { games: MOCK_GAMES } }),
    'library.addManual': (req) => ({
      ok: true,
      value: { ...MOCK_GAME, id: 'manual:mock', store: 'manual', title: 'Manual game (mock)', installDir: req.path },
    }),
    'library.translationStatus': () => ({ ok: true, value: { installed: [], recoveryRequired: false, busy: false } }),
    'library.updateTranslation': () => ({ ok: true, value: { installed: [], recoveryRequired: false, busy: false } }),
    'library.restoreTranslation': () => ({ ok: true, value: { installed: [], recoveryRequired: false, busy: false } }),
    'report.locate': () => ({ ok: true, value: { project: MOCK_PROJECT, game: MOCK_GAME, match: 'not-found' } }),
    'library.removePreview': (req) => {
      const game = MOCK_GAMES.find((g) => g.id === req.gameId);
      if (!game) return { ok: false, error: { code: 'GAME_NOT_FOUND', message: `game not registered: ${req.gameId}` } };
      const first = game.id === MOCK_GAME.id;
      return {
        ok: true,
        value: { gameId: game.id, title: game.title, hasProject: first, ...(first ? { projectName: 'Fixture PT-BR (mock)' } : {}), patchInstalled: first, jobRunning: false },
      };
    },
    'library.remove': (req) => ({ ok: true, value: { projectDeleted: req.deleteProject, canRestore: !req.deleteProject } }),
    'library.restore': (req) => {
      const game = MOCK_GAMES.find((g) => g.id === req.gameId);
      return game ? { ok: true, value: game } : { ok: false, error: { code: 'GAME_NOT_FOUND', message: `nothing to restore for ${req.gameId}` } };
    },
    'project.inspect': (req) => {
      const base = {
        gameId: req.gameId,
        protection: { encrypted: [], anticheat: [], signed: [], verdict: 'clear' as const },
        warnings: ['mock data'],
      };
      if (req.gameId === 'gog:2048') {
        return {
          ok: true,
          value: {
            ...base,
            adapterId: null,
            engine: {
              engine: 'unknown' as const,
              confidence: 0.2,
              evidences: [{ kind: 'file' as const, path: 'IronOrchard.exe', detail: 'EAC bootstrap', weight: 0.2 }],
            },
            protection: {
              encrypted: [],
              anticheat: [{ kind: 'file' as const, path: 'EasyAntiCheat/', detail: 'Easy Anti-Cheat', weight: 0.9 }],
              signed: [],
              verdict: 'blocked' as const,
            },
            level: null,
            strategy: null,
            blockers: [{ code: 'PROTECTED_ANTICHEAT' as const, message: 'Easy Anti-Cheat detected' }],
          },
        };
      }
      return {
        ok: true,
        value: {
          ...base,
          adapterId: 'fixture-json',
          engine: {
            engine: 'fixture-json' as const,
            confidence: 0.95,
            evidences: [
              { kind: 'file' as const, path: 'data/strings.json', detail: 'known key layout', weight: 0.6 },
              { kind: 'dir' as const, path: 'data/', weight: 0.35 },
            ],
          },
          level: 'L2' as const,
          strategy: 'overlay-new-files' as const,
          estimatedSegments: 1200,
          estimatedChars: 48_000,
          blockers: [],
        },
      };
    },
    'project.create': (req) => ({
      ok: true,
      value: {
        ...MOCK_PROJECT,
        name: req.name,
        gameId: req.gameId,
        adapterId: req.adapterId,
        languages: { source: req.sourceLang, target: req.targetLang },
        translation: { ...MOCK_PROJECT.translation, providerChain: req.providerChain },
      },
    }),
    'project.open': () => ({ ok: true, value: MOCK_PROJECT }),
    'project.export': () => ({ ok: true, value: { path: '/demo/export' } }),
    'project.import': () => ({ ok: true, value: { applicable: 0, conflicts: 0, skipped: 0, glossaryAdded: 0 } }),
    'project.usage': () => ({ ok: true, value: {
      calls: 0, inputTokens: 0, outputTokens: 0, costUsd: null, reserved: 0, unmeasured: 0, uncertain: 0, limit: null, remaining: null,
    } }),
    'project.plan': () => ({ ok: true, value: { detected: 0, reused: 0, new: 0, changed: 0, removed: 0, pending: 0, selected: 0, estimatedInput: 0, estimatedOutput: 0, categories: [] } }),
    'project.refresh': () => ({ ok: true, value: { detected: 0, reused: 0, new: 0, changed: 0, removed: 0, pending: 0, selected: 0, estimatedInput: 0, estimatedOutput: 0, categories: [] } }),
    'job.recoverable': () => ({ ok: true, value: { jobId: null } }),
    'job.start': (req) => {
      const jobId = `job-${++this.jobSeq}`;
      this.simulate(jobId, req.kind);
      return { ok: true, value: { jobId } };
    },
    'job.cancel': (req) => {
      const timer = this.timers.get(req.jobId);
      if (timer) {
        clearTimeout(timer);
        this.timers.delete(req.jobId);
        this.emit('pipeline', { type: 'job.finished', jobId: req.jobId, ok: false, error: { code: 'CANCELLED', message: 'cancelled' } });
      }
      return { ok: true, value: { cancelled: timer !== undefined } };
    },
    'job.pause': (req) => {
      const timer = this.timers.get(req.jobId);
      if (timer) {
        clearTimeout(timer);
        this.timers.delete(req.jobId);
        this.emit('pipeline', { type: 'job.finished', jobId: req.jobId, ok: false, error: { code: 'CANCELLED', message: 'paused', hint: 'paused' } });
      }
      return { ok: true, value: { paused: timer !== undefined } };
    },
    'job.resume': (req) => {
      this.simulate(req.jobId, 'translate');
      return { ok: true, value: { resumed: true } };
    },
    'segments.list': (req) => {
      const q = req.search?.toLowerCase();
      const hits = MOCK_SEGMENTS.filter(
        (s) => (req.status === undefined || s.status === req.status) && (q === undefined || s.source.toLowerCase().includes(q) || s.target.toLowerCase().includes(q)),
      );
      return {
        ok: true,
        value: {
          total: hits.length,
          offset: req.offset,
          segments: hits.slice(req.offset, req.offset + req.limit),
          counts: { untranslated: MOCK_SEGMENTS.length },
        },
      };
    },
    'segments.suggest': () => ({ ok: true, value: {} }),
    'segments.update': (req) => {
      const base = MOCK_SEGMENTS.find((s) => s.id === req.segmentId);
      if (!base) return { ok: false, error: { code: 'WORKSPACE_MISSING', message: 'segment not found' } };
      return { ok: true, value: { segment: { ...base, target: req.target, status: 'reviewed' }, issues: [] } };
    },
    'dialog.pickFolder': () => ({ ok: true, value: { path: '/mock/picked' } }),
    'validation.list': () => ({
      ok: true,
      value: { issues: [{ rule: 'empty-target', severity: 'warning', message: 'mock issue', segmentId: 'seg-1' }] },
    }),
    'project.updateSettings': (req) => {
      const { reviewer: _old, ...translation } = MOCK_PROJECT.translation;
      void _old;
      return {
        ok: true,
        value: {
          ...MOCK_PROJECT,
          translation: {
            ...translation,
            ...(req.translator ? { providerChain: [req.translator] } : {}),
            ...(req.reviewer ? { reviewer: req.reviewer } : {}),
            ...(req.styleGuide !== undefined ? { styleGuide: req.styleGuide } : {}),
          },
        },
      };
    },
    'glossary.list': () => ({ ok: true, value: { glossary: this.glossary, suggestions: this.suggestions, ...(this.suggestions.length ? { suggestedBy: 'mock' } : {}) } }),
    'glossary.suggest': () => {
      this.suggestions = [
        { term: 'Velmora', kind: 'place', caseSensitive: true },
        { term: 'writ', translation: 'salvo-conduto', kind: 'item', caseSensitive: false },
      ];
      return { ok: true, value: { candidates: 2, suggestions: this.suggestions } };
    },
    'glossary.accept': (req) => {
      const want = req.terms ? new Set(req.terms) : undefined;
      const added = this.suggestions.filter((s) => (want ? want.has(s.term) : true) && !this.glossary.some((g) => g.term === s.term));
      this.glossary = [...this.glossary, ...added];
      this.suggestions = want === undefined ? [] : this.suggestions.filter((s) => !want.has(s.term));
      return { ok: true, value: { added, remaining: this.suggestions.length } };
    },
    'glossary.save': (req) => {
      this.glossary = req.entries;
      return { ok: true, value: { glossary: this.glossary } };
    },
    'settings.ai.get': () => ({ ok: true, value: MOCK_AI }),
    'settings.ai.save': (req) => ({
      ok: true,
      value: {
        ...MOCK_AI,
        ...(req.cliModels ? { cliModels: req.cliModels } : {}),
        endpoint: req.endpoint ? { baseUrl: req.endpoint.baseUrl, model: req.endpoint.model, hasApiKey: req.endpoint.apiKey !== undefined, local: true } : null,
        defaultProvider: req.defaultProvider ?? null,
      },
    }),
    'provider.models': () => ({ ok: true, value: { models: ['qwen2.5:7b', 'llama3.1:8b'] } }),
    'provider.status': (req) => ({ ok: true, value: { providerId: req.providerId, model: 'mock-1', status: 'ready' } }),
    'installer.testPatch': (req) => ({ ok: true, value: { installerPath: req.outputDir + '/TEST.exe', segments: 1, total: 1 } }),
    'installer.build': (req) => ({
      ok: true,
      value: { installerPath: `${req.outputDir}/installer-mock.exe`, sha256: SHA },
    }),
  };

  dispose(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  private simulate(jobId: string, kind: string): void {
    this.emit('pipeline', { type: 'job.started', jobId, kind });
    const steps = 5;
    let step = 0;
    const tick = (): void => {
      step += 1;
      this.emit('pipeline', { type: 'job.progress', jobId, progress: step / steps });
      this.emit('pipeline', {
        type: 'batch.done',
        jobId,
        batchId: `batch-${step}`,
        usage: { inputTokens: 1200, outputTokens: 900 },
      });
      if (step < steps) {
        this.timers.set(jobId, setTimeout(tick, 100));
      } else {
        this.timers.delete(jobId);
        this.emit('pipeline', { type: 'job.finished', jobId, ok: true });
      }
    };
    this.timers.set(jobId, setTimeout(tick, 100));
  }
}
