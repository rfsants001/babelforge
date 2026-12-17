import { createManualScanner } from '@babelforge/game-library';
import {
  ProjectManifestSchema,
  type Adapter,
  type AdapterContext,
  type GameInstall,
  type LangTag,
  type ProjectManifest,
} from '@babelforge/contracts';
import { failure, PipelineFailure } from './errors.js';
import type { InspectResult, PipelineDeps } from './types.js';

export const DEFAULT_LANGUAGES = { source: 'en', target: 'pt-BR' } as const;

export interface ManifestInput {
  id: string;
  game: GameInstall;
  adapter: Adapter;
  languages: { source: LangTag; target: LangTag };
  provider: string;
  batchSize?: number;
  maxRetries: number;
  authors: string[];
  now: string;
}

export function buildManifest(i: ManifestInput): ProjectManifest {
  const defaults = i.adapter.translationDefaults;
  const cliBatchSize = i.provider === 'codex' || i.provider === 'claude-code' ? defaults?.cliBatchSize : undefined;
  return ProjectManifestSchema.parse({
    schemaVersion: 1,
    id: i.id,
    name: `${i.game.title} (${i.languages.target})`,
    gameId: i.game.id,
    gameTitle: i.game.title,
    adapterId: i.adapter.manifest.id,
    adapterVersion: i.adapter.manifest.version,
    languages: i.languages,
    baseline: { ...(i.game.storeBuildId !== undefined ? { storeBuildId: i.game.storeBuildId } : {}), files: {} },
    translation: {
      providerChain: [i.provider], batchSize: i.batchSize ?? cliBatchSize ?? 40, maxRetries: i.maxRetries,
      ...(defaults?.styleGuide ? { styleGuide: defaults.styleGuide } : {}),
    },
    credits: { authors: i.authors, translationLicense: 'CC-BY-4.0' },
    createdAt: i.now,
    updatedAt: i.now,
  });
}

export function adapterContext(
  deps: PipelineDeps,
  adapter: Adapter,
  game: GameInstall,
  project: ProjectManifest,
  workDir: string,
  signal: AbortSignal,
): AdapterContext {
  return { game, project, workDir, log: deps.logger, signal };
}

/** Registers the folder as a manual game; the game-library validates the path. */
export async function registerGame(path: string): Promise<GameInstall> {
  const added = await createManualScanner().add(path);
  if (!added.ok) throw new PipelineFailure(added.error);
  return added.value;
}

export interface Inspected extends InspectResult {
  adapter: Adapter;
  adapterId: string;
}

interface InspectOptions {
  projectId: string;
  languages?: { source: LangTag; target: LangTag };
  provider?: string;
  workDir: string;
}

/** scan + detect + pick adapter + adapter.inspect. Writes nothing. Throws PipelineFailure on blockers. */
export function inspectGame(
  deps: PipelineDeps, gamePath: string, signal: AbortSignal, opts: InspectOptions & { reportUnsupported: true },
): Promise<InspectResult & { adapter?: Adapter }>;
export function inspectGame(
  deps: PipelineDeps, gamePath: string, signal: AbortSignal, opts: InspectOptions,
): Promise<Inspected>;
export async function inspectGame(
  deps: PipelineDeps, gamePath: string, signal: AbortSignal, opts: InspectOptions & { reportUnsupported?: true },
): Promise<InspectResult & { adapter?: Adapter }> {
  const game = await registerGame(gamePath);
  const detections = await deps.detectors.detectAll(game);
  const top = detections[0];
  if (!top || top.engine === 'unknown') {
    throw failure('ENGINE_UNKNOWN', `engine não reconhecida em ${game.installDir}`, 'adicione um detector/adapter para esta engine');
  }
  const adapter = await deps.adapters.pick(game, detections, deps.logger);
  if (!adapter) {
    const message = 'No translation adapter for ' + top.engine;
    if (!opts.reportUnsupported) throw failure('ADAPTER_UNAVAILABLE', message);
    return {
      game, detections, adapterId: null,
      report: {
        gameId: game.id, adapterId: null, engine: top, level: null, strategy: null,
        protection: { verdict: 'warn', encrypted: [], anticheat: [], signed: [] },
        blockers: [{ code: 'ADAPTER_UNAVAILABLE', message }], warnings: [],
      },
    };
  }
  const provisional = buildManifest({
    id: opts.projectId,
    game,
    adapter,
    languages: opts.languages ?? DEFAULT_LANGUAGES,
    provider: opts.provider ?? 'mock',
    maxRetries: 2,
    authors: [],
    now: (deps.now?.() ?? new Date()).toISOString(),
  });
  const analyzed = await adapter.inspect(adapterContext(deps, adapter, game, provisional, opts.workDir, signal));
  const report = analyzed.engine.engine === top.engine && analyzed.engine.evidences.length === 0
    ? { ...analyzed, engine: { ...top, ...analyzed.engine, evidences: top.evidences } }
    : analyzed;
  const blocker = report.blockers[0];
  if (blocker && !opts.reportUnsupported) throw failure(blocker.code, blocker.message);
  if (report.protection.verdict === 'blocked') {
    const p = report.protection;
    const code = p.encrypted.length > 0 ? 'PROTECTED_ENCRYPTED' : p.anticheat.length > 0 ? 'PROTECTED_ANTICHEAT' : 'PROTECTED_SIGNED';
    throw failure(code, 'jogo protegido: não é possível gerar patch');
  }
  return { game, detections, adapterId: adapter.manifest.id, report, adapter };
}
