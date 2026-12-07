import { Injectable } from '@angular/core';
import type { BfError, CompatibilityReport, GameInstall, PipelineEvent, ProjectManifest, ValidationIssue } from '@babelforge/contracts';
import { BfFailure, CoreService, type EditorSegment, type NewProject } from './core.service';
import { generateSegments } from './segments';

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
  async inspect(gameId: string): Promise<CompatibilityReport> {
    await this.enter('inspect');
    return gameId === 'gog:2048' ? BLOCKED_REPORT : { ...OK_REPORT, gameId };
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
  async startJob(): Promise<string> {
    await this.enter('startJob');
    return 'job-1';
  }
  async cancelJob(jobId: string): Promise<boolean> {
    await this.enter('cancelJob');
    this.emit({ type: 'job.finished', jobId, ok: false, error: { code: 'CANCELLED', message: 'cancelled' } });
    return true;
  }
  async validate(): Promise<ValidationIssue[]> {
    await this.enter('validate');
    return [];
  }
  async buildInstaller(_projectId: string, outputDir: string) {
    await this.enter('buildInstaller');
    return { installerPath: `${outputDir}/installer-mock.exe`, sha256: 'a'.repeat(64) };
  }
  async listSegments(): Promise<EditorSegment[]> {
    await this.enter('listSegments');
    return generateSegments(this.segmentCount);
  }
  onPipeline(cb: (event: PipelineEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
}
