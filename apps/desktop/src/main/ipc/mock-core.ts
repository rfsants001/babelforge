import type { GameInstall, PipelineEvent, ProjectManifest } from '@babelforge/contracts';
import type { HandlerMap } from './router.js';

/**
 * Core falso (dados coerentes com os contratos) até a T-035b ligar o core real.
 * Nada aqui toca disco, rede ou o jogo.
 */
const NOW = '2026-12-06T12:00:00.000Z';
const SHA = 'a'.repeat(64);

const MOCK_GAME: GameInstall = {
  id: 'steam:1000001',
  store: 'steam',
  title: 'Fixture Quest (mock)',
  installDir: '/mock/steam/Fixture Quest',
  executables: ['FixtureGame.exe'],
  sizeBytes: 123_456_789,
  detectedAt: NOW,
};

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

export type EmitEvent = (event: 'pipeline', payload: PipelineEvent) => void;

export class MockCoreService {
  private jobSeq = 0;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly emit: EmitEvent = () => undefined) {}

  readonly handlers: HandlerMap = {
    'library.scan': () => ({ ok: true, value: { games: [MOCK_GAME] } }),
    'library.addManual': (req) => ({
      ok: true,
      value: { ...MOCK_GAME, id: 'manual:mock', store: 'manual', title: 'Manual game (mock)', installDir: req.path },
    }),
    'project.inspect': (req) => ({
      ok: true,
      value: {
        gameId: req.gameId,
        adapterId: 'fixture-json',
        engine: { engine: 'fixture-json', confidence: 0.95, evidences: [] },
        protection: { encrypted: [], anticheat: [], signed: [], verdict: 'clear' },
        level: 'L2',
        strategy: 'overlay-new-files',
        estimatedSegments: 1200,
        estimatedChars: 48_000,
        blockers: [],
        warnings: ['mock data'],
      },
    }),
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
    'validation.list': () => ({
      ok: true,
      value: { issues: [{ rule: 'empty-target', severity: 'warning', message: 'mock issue', segmentId: 'seg-1' }] },
    }),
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
    const timer = setTimeout(() => {
      this.timers.delete(jobId);
      this.emit('pipeline', { type: 'job.progress', jobId, progress: 1 });
      this.emit('pipeline', { type: 'job.finished', jobId, ok: true });
    }, 500);
    this.timers.set(jobId, timer);
  }
}
