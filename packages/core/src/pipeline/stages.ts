import { readFileSync } from 'node:fs';
import { assertProtection, meteredTask, preflightProvider } from './preflight.js';
import { readiness } from './readiness.js';
import { mkdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { ensureCapacity } from './space.js';
import { dirname, join, resolve } from 'node:path';
import type { Adapter, AdapterContext, BfErrorCode, GameInstall, PipelineEvent, ProjectManifest, ReviewResponse, Segment } from '@babelforge/contracts';
import { buildInstaller } from '@babelforge/installer-builder';
import { buildPatch, verifyPatchOnCopy, type PatchMeta, type PatchVerification } from '@babelforge/patch-builder';
import { filterGlossary, runTranslationJob, type JobStats } from '@babelforge/translation-engine';
import { hasBlockingIssues, validateSegments } from '@babelforge/validation';
import { installedPatchBaseline, mergeIncremental } from '@babelforge/workspace';
import { z } from 'zod';
import { withAdapterValidation } from './adapter-validation.js';
import { failure } from './errors.js';
import { adapterContext, buildManifest, DEFAULT_LANGUAGES, inspectGame } from './inspect.js';
import {
  InspectFileSchema,
  layout,
  loadSegments,
  readCharacters,
  readGame,
  readGlossary,
  readJson,
  readManifest,
  readRequired,
  saveSegments,
  writeJson,
} from './project-files.js';
import { pendingSelection, reuseApproved, reuseEdition } from './translation-plan.js';
import { newUlid } from './ulid.js';
import type { PipelineDeps, PipelineRequest, PipelineResult, StageName } from './types.js';

/** Error code used when a stage throws something without a valid BfError code. */
export const STAGE_FALLBACK: Record<StageName, BfErrorCode> = {
  inspect: 'GAME_NOT_FOUND',
  project: 'WORKSPACE_MISSING',
  extract: 'BUILD_FAILED',
  translate: 'PROVIDER_UNAVAILABLE',
  review: 'PROVIDER_UNAVAILABLE',
  validate: 'VALIDATION_FAILED',
  apply: 'BUILD_FAILED',
  build: 'BUILD_FAILED',
  patch: 'BUILD_FAILED',
  verify: 'PATCH_TEST_FAILED',
  installer: 'INSTALLER_FAILED',
};

/** Mutable state shared by the stages of one run. */
export interface RunState {
  verification?: PatchVerification;
  readyForRelease?: boolean;
  applied?: boolean;
  built?: boolean;
  packaged?: boolean;
  result: Omit<PipelineResult, 'jobId' | 'projectDir' | 'stages' | 'artifacts'>;
}

export interface StageEnv {
  deps: PipelineDeps;
  req: PipelineRequest;
  jobId: string;
  projectDir: string;
  signal: AbortSignal;
  emit(event: PipelineEvent): void;
  /** Fraction (0..1) of the current stage. */
  progress(fraction: number): void;
  state: RunState;
}

type Stage = (env: StageEnv) => Promise<void>;

const nowIso = (deps: PipelineDeps): string => (deps.now?.() ?? new Date()).toISOString();

async function loadAdapterContext(env: StageEnv): Promise<{ ctx: AdapterContext; adapter: Adapter; project: ProjectManifest; game: GameInstall }> {
  const project = await readManifest(env.projectDir);
  const game = await readGame(env.projectDir);
  const adapter = env.deps.adapters.get(project.adapterId);
  if (!adapter) throw failure('ADAPTER_UNAVAILABLE', `adapter não registrado: ${project.adapterId}`);
  const workDir = layout(env.projectDir).work;
  await mkdir(workDir, { recursive: true });
  return { ctx: adapterContext(env.deps, adapter, game, project, workDir, env.signal), adapter, project, game };
}

const inspect: Stage = async (env) => {
  if (!env.req.gamePath) throw failure('GAME_NOT_FOUND', 'gamePath é obrigatório no estágio inspect');
  const files = layout(env.projectDir);
  const existing = await readJson(files.inspect);
  const prior = InspectFileSchema.safeParse(existing);
  const projectId = prior.success ? prior.data.projectId : newUlid();
  await mkdir(files.work, { recursive: true });
  const r = await inspectGame(env.deps, resolve(env.req.gamePath), env.signal, {
    projectId,
    ...(env.req.languages ? { languages: env.req.languages } : {}),
    ...(env.req.provider ? { provider: env.req.provider } : {}),
    workDir: files.work,
  });
  await writeJson(files.inspect, {
    projectId,
    game: r.game,
    detections: r.detections,
    adapterId: r.adapterId,
    report: r.report,
  });
  env.state.result.report = r.report;
};

const project: Stage = async (env) => {
  const files = layout(env.projectDir);
  const info = await readRequired(files.inspect, InspectFileSchema, 'inspeção do jogo');
  if ((await readJson(files.manifest)) === undefined) {
    const adapter = env.deps.adapters.get(info.adapterId);
    if (!adapter) throw failure('ADAPTER_UNAVAILABLE', `adapter não registrado: ${info.adapterId}`);
    const manifest = buildManifest({
      id: info.projectId,
      game: info.game,
      adapter,
      languages: env.req.languages ?? DEFAULT_LANGUAGES,
      provider: env.req.provider ?? 'mock',
      ...(env.req.batchSize !== undefined ? { batchSize: env.req.batchSize } : {}),
      maxRetries: env.req.maxRetries ?? 2,
      authors: env.req.authors ?? [],
      now: nowIso(env.deps),
    });
    await writeJson(files.manifest, manifest);
  }
  await persistSettings(env);
  if ((await readJson(files.glossary)) === undefined) await writeJson(files.glossary, []);
  if ((await readJson(files.characters)) === undefined) await writeJson(files.characters, []);
  await mkdir(files.translations, { recursive: true });
};

const extract: Stage = async (env) => {
  const { ctx, adapter } = await loadAdapterContext(env);
  const extracted = await adapter.extract(ctx);
  const merged = mergeIncremental(await loadSegments(env.projectDir), extracted);
  await saveSegments(env.projectDir, merged);
};

/** `reviewer` e `styleGuide` do pedido ficam gravados no projeto (valem para as próximas execuções). */
async function persistSettings(env: StageEnv): Promise<ProjectManifest> {
  const manifest = await readManifest(env.projectDir);
  const { reviewer, styleGuide } = env.req;
  const changed =
    (reviewer !== undefined && reviewer !== manifest.translation.reviewer) ||
    (styleGuide !== undefined && styleGuide !== manifest.translation.styleGuide);
  if (!changed) return manifest;
  const next: ProjectManifest = {
    ...manifest,
    translation: {
      ...manifest.translation,
      ...(reviewer !== undefined ? { reviewer } : {}),
      ...(styleGuide !== undefined ? { styleGuide } : {}),
    },
    updatedAt: nowIso(env.deps),
  };
  await writeJson(layout(env.projectDir).manifest, next);
  return next;
}

/** Explicit, metered alternative for one line. Only the Editor may commit the result. */
export async function previewTarget(deps: PipelineDeps, projectDir: string, id: string, hash: string, jobId: string, signal: AbortSignal) {
  const project = await readManifest(projectDir);
  const current = (await loadSegments(projectDir)).find(row => row.id === id);
  if (!current || current.status === 'orphaned' || current.sourceHash !== hash) throw failure('EDIT_CONFLICT', 'Reload the segment');
  const provider = deps.providerFactory(project.translation.providerChain[0] ?? 'mock');
  if (!provider) throw failure('PROVIDER_UNAVAILABLE', 'Provider unavailable');
  const adapter = deps.adapters.get(project.adapterId);
  if (!adapter) throw failure('ADAPTER_UNAVAILABLE', 'Adapter unavailable');
  await preflightProvider({ deps, projectDir }, [current]);
  const glossary = await readGlossary(projectDir);
  const characters = await readCharacters(projectDir);
  const jobs = deps.stores.jobs;
  jobs.create({ id: jobId, projectId: projectDir, kind: 'preview', state: 'running', startedAt: nowIso(deps) });
  try {
    const result = await runTranslationJob({
      jobId, segments: [{ ...current, target: '', status: 'untranslated' }], provider, signal,
      stores: deps.stores.translation, promptVersion: 'preview.' + jobId, batchSize: 1, maxBatchChars: 5000,
      sourceLang: project.languages.source, targetLang: project.languages.target, glossary, characters,
      ...(project.translation.styleGuide ? { styleGuide: project.translation.styleGuide } : {}),
      validation: { context: withAdapterValidation({ project, glossary, characters }, adapter), maxRetries: 0 },
    });
    if (result.error) throw failure(result.error.code, result.error.message);
    const row = result.segments[0];
    if (row?.status !== 'translated' || !row.target.trim()) throw failure('VALIDATION_FAILED', 'Invalid preview');
    jobs.updateState(jobId, 'completed', { progress: 1, finishedAt: nowIso(deps) });
    return row.target;
  } catch (error) {
    jobs.updateState(jobId, 'failed', { finishedAt: nowIso(deps) });
    throw error;
  }
}

const translate: Stage = async (env) => {
  await persistSettings(env);
  const { project: manifest, adapter } = await loadAdapterContext(env);
  const providerId = env.req.provider ?? manifest.translation.providerChain[0] ?? 'mock';
  const provider = env.deps.providerFactory(providerId);
  if (!provider) throw failure('PROVIDER_UNAVAILABLE', `provider desconhecido: ${providerId}`);
  const segments = await loadSegments(env.projectDir);
  await preflightProvider(env, segments);
  if (segments.length === 0) throw failure('WORKSPACE_MISSING', 'nenhum segmento: rode extract antes', 'bf extract -p <projeto>');
  const glossary = await readGlossary(env.projectDir);
  const characters = await readCharacters(env.projectDir);

  const large = segments.filter((segment) => segment.status !== 'orphaned').length >= 1_000;
  let selectedIds = env.req.scope && pendingSelection(segments, env.req.scope).map((segment) => segment.id);
  if (env.req.scope?.sampleSize) {
    const file = join(layout(env.projectDir).requests, env.jobId + '.selection.json');
    const saved = await readJson(file);
    if (saved !== undefined) {
      const allowed = new Set(z.array(z.string()).parse(saved));
      selectedIds = pendingSelection(segments, { ...env.req.scope, sampleSize: undefined }).filter((segment) => allowed.has(segment.id)).map((segment) => segment.id);
    }
    else await writeJson(file, selectedIds);
  }
  const context = withAdapterValidation({ project: manifest, glossary, characters }, adapter);
  const requested = new Set(selectedIds ?? pendingSelection(segments).map((segment) => segment.id));
  let prepared = reuseApproved(segments, requested, context);
  if (env.req.reuseFrom) {
    prepared = await reuseEdition(env.req.reuseFrom, prepared, requested, context, providerId);
    await saveSegments(env.projectDir, prepared);
  }
  if (selectedIds) selectedIds = pendingSelection(prepared).filter((segment) => requested.has(segment.id)).map((segment) => segment.id);
  const legacyCli = adapter.manifest.id === 'unreal-legacy' && provider.info.kind === 'cli-agent';
  const outcome = await runTranslationJob({
    jobId: env.jobId,
    segments: prepared,
    provider,
    ...(env.req.scope?.tokenBudget ? { tokenBudget: env.req.scope.tokenBudget } : {}),
    ...(selectedIds ? { ids: selectedIds } : {}),
    stores: env.deps.stores.translation,
    sourceLang: manifest.languages.source,
    targetLang: manifest.languages.target,
    glossary,
    characters,
    ...(manifest.translation.styleGuide !== undefined ? { styleGuide: manifest.translation.styleGuide } : {}),
    batchSize: env.req.batchSize ?? manifest.translation.batchSize,
    groupRepeated: legacyCli,
    ...(large || provider.info.kind === 'cli-agent' ? { maxBatchChars: legacyCli ? 10_000 : 5_000 } : {}),
    resilient: large,
    concurrency: large && provider.info.kind === 'cli-agent' ? (legacyCli ? 4 : 2) : 1,
    persistProgress: async (partial) => { await saveSegments(env.projectDir, partial); },
    validation: {
      context,
      maxRetries: env.req.maxRetries ?? manifest.translation.maxRetries,
    },
    signal: env.signal,
    now: () => nowIso(env.deps),
    onEvent: (e) => {
      if (e.type === 'batch.done') {
        env.emit({ type: 'batch.done', jobId: env.jobId, batchId: e.batchId });
      } else if (e.type === 'job.progress') {
        env.progress(e.fraction);
      } else if (e.type === 'translation.progress' || e.type === 'provider.usage') {
        env.emit(e);
      }
    },
  });
  // Partial work survives cancellation/failure: finished batches are persisted before reporting.
  await saveSegments(env.projectDir, outcome.segments);
  env.state.result.translation = outcome.stats as JobStats;
  if (outcome.status === 'cancelled') throw failure('CANCELLED', outcome.error?.message ?? 'tradução cancelada');
  if (outcome.status === 'failed' && outcome.error) throw failure(outcome.error.code, outcome.error.message, outcome.error.hint);
  if (outcome.status === 'partial') throw failure('TRANSLATION_INCOMPLETE', `${outcome.stats.deferredSegments} trecho(s) pendente(s) após as tentativas`);
};

const REVIEW_BATCH = 25;

/**
 * Revisão por IA (T-053), opcional: só roda com um revisor configurado. Cada segmento traduzido (não
 * revisado por pessoa) vai ao revisor com o glossário do lote; o veredito fica em `segment.aiReview`
 * e vira aviso `ai-review` com sugestão. Nada é aplicado sozinho.
 */
const review: Stage = async (env) => {
  const manifest = await persistSettings(env);
  if (env.req.scope?.sampleSize || env.req.scope?.category || env.req.scope?.tokenBudget) return;
  const reviewerId = env.req.reviewer ?? manifest.translation.reviewer;
  if (!reviewerId) return;
  const reviewer = env.deps.providerFactory(reviewerId);
  if (!reviewer?.review) throw failure('PROVIDER_UNAVAILABLE', `o provider ${reviewerId} não faz revisão`);
  const translator = env.req.provider ?? manifest.translation.providerChain[0];
  if (translator === reviewerId) env.deps.logger.warn('revisor igual ao tradutor: prefira outro modelo', { reviewer: reviewerId });

  const segments = await loadSegments(env.projectDir);
  const glossary = await readGlossary(env.projectDir);
  const byId = new Map(segments.map((s) => [s.id, s]));
  const todo = segments.filter(
    (s) => s.status === 'translated' && s.target !== '' && !(s.aiReview?.target === s.target && s.aiReview.by === reviewerId),
  );
  if (todo.length) await preflightProvider(env, todo);
  let reviewed = 0;
  let flagged = 0;

  // Resposta fora do protocolo: divide o lote ao meio até isolar o problema (igual à tradução).
  const run = async (batch: Segment[], label: string): Promise<ReviewResponse['items']> => {
    if (env.signal.aborted) throw failure('CANCELLED', 'revisão cancelada');
    const request = {
      batchId: `review-${env.jobId}-${label}`,
      sourceLang: manifest.languages.source,
      targetLang: manifest.languages.target,
      items: batch.map((s) => ({ id: s.id, source: s.source, target: s.target, context: s.context })),
      glossary: filterGlossary(glossary, batch),
      ...(manifest.translation.styleGuide ? { styleGuide: manifest.translation.styleGuide } : {}),
    };
    const res = await meteredTask(env.deps, env.jobId, 'review', reviewer,
      Math.ceil(JSON.stringify(request).length / 3) + batch.length * 40, () => reviewer.review!(request, env.signal));
    if (res.ok) {
      if (res.value.usage) env.emit({ type: 'provider.usage', jobId: env.jobId, usage: res.value.usage });
      return res.value.items;
    }
    if (res.error.code === 'PROVIDER_BAD_RESPONSE' && batch.length > 1) {
      const mid = Math.ceil(batch.length / 2);
      return [...(await run(batch.slice(0, mid), `${label}a`)), ...(await run(batch.slice(mid), `${label}b`))];
    }
    throw failure(res.error.code, res.error.message, res.error.hint);
  };

  for (let i = 0; i < todo.length; i += REVIEW_BATCH) {
    const batch = todo.slice(i, i + REVIEW_BATCH);
    const items = await run(batch, String(i / REVIEW_BATCH));
    const at = nowIso(env.deps);
    for (const item of items) {
      const seg = byId.get(item.id);
      if (!seg) continue;
      byId.set(item.id, {
        ...seg,
        aiReview: {
          by: reviewerId,
          verdict: item.verdict,
          target: seg.target,
          ...(item.verdict === 'fix' && item.suggestion ? { suggestion: item.suggestion } : {}),
          ...(item.comment ? { comment: item.comment } : {}),
          at,
        },
      });
      reviewed += 1;
      if (item.verdict === 'fix') flagged += 1;
    }
    // Lotes concluídos sobrevivem a cancelamento/falha.
    await saveSegments(env.projectDir, segments.map((s) => byId.get(s.id) ?? s));
    env.progress(Math.min(1, (i + batch.length) / todo.length));
  }
  env.state.result.review = { reviewer: reviewerId, reviewed, flagged };
};

const validate: Stage = async (env) => {
  const { project: manifest, adapter } = await loadAdapterContext(env);
  const segments = await loadSegments(env.projectDir);
  const glossary = await readGlossary(env.projectDir);
  const characters = await readCharacters(env.projectDir);
  const issues = validateSegments(segments.filter(s => s.status !== 'orphaned'), withAdapterValidation({ project: manifest, glossary, characters }, adapter));
  const errors = issues.filter((i) => i.severity === 'error').length;
  const blocked = segments.filter((s) => s.status === 'blocked').length;
  env.state.result.validation = { issues: issues.length, errors, blocked };
  env.emit({ type: 'validation.issues', jobId: env.jobId, count: issues.length });
  const coverage = readiness(segments, issues);
  env.state.readyForRelease = coverage.complete;
  await writeJson(layout(env.projectDir).validation, { issues, blocked, coverage });
  if (hasBlockingIssues(issues) || blocked > 0) {
    throw failure(
      'VALIDATION_FAILED',
      `${errors} erro(s) de validação e ${blocked} segmento(s) bloqueado(s): apply não executado`,
      `veja ${layout(env.projectDir).validation}; corrija os alvos em translations/ e retome o job`,
    );
  }
};

async function assertReleaseReady(env: StageEnv): Promise<void> {
  await assertProtection(env);
  if (env.state.readyForRelease === undefined) await validate(env);
  if (!env.state.readyForRelease) {
    const coverage = readiness(await loadSegments(env.projectDir), []);
    throw failure('TRANSLATION_INCOMPLETE', `${coverage.ready}/${coverage.total} trechos prontos`, coverage.firstPending);
  }
}

const apply: Stage = async (env) => {
  await assertReleaseReady(env);
  const { ctx, adapter } = await loadAdapterContext(env);
  await adapter.apply(ctx, await loadSegments(env.projectDir));
  env.state.applied = true;
};

const build: Stage = async (env) => {
  // A resumed command must never distribute intermediate files from an older edit or test patch.
  if (!env.state.applied) await apply(env);
  await assertReleaseReady(env);
  const { ctx, adapter } = await loadAdapterContext(env);
  await adapter.build(ctx);
  const verified = await adapter.verify(ctx, await loadSegments(env.projectDir));
  if (!verified.ok) {
    throw failure('VERIFY_FAILED', `adapter.verify falhou: ${verified.issues[0]?.message ?? 'build diverge do esperado'}`);
  }
  env.state.built = true;
};

const PatchInfoSchema = z.object({ patchFile: z.string(), sha256: z.string() });

function patchMeta(manifest: ProjectManifest, game: GameInstall, adapter: Adapter, anchorFile: string, now: string): PatchMeta {
  return {
    patchId: manifest.id,
    name: `Tradução ${manifest.languages.target} — ${game.title}`,
    version: '1.0.0',
    game: {
      title: game.title,
      stores: [{ store: game.store }],
      ...(game.storeBuildId !== undefined ? { gameBuildId: game.storeBuildId } : {}),
      anchorFile,
    },
    language: { source: manifest.languages.source, target: manifest.languages.target },
    authors: manifest.credits.authors,
    translationLicense: manifest.credits.translationLicense,
    generator: {
      name: 'babelforge',
      ...buildInfo,
      adapterId: adapter.manifest.id,
      adapterVersion: adapter.manifest.version,
    },
    disclaimer: 'Tradução feita por fãs. O jogo e as marcas pertencem aos respectivos donos; este pacote não contém arquivos do jogo.',
    createdAt: now,
  };
}

declare const __BF_BUILD__: { version: string; commit?: string };
// Electron injects metadata when bundling. The CLI reads the metadata next to its compiled core.
function generatorInfo(): typeof __BF_BUILD__ {
  if (typeof __BF_BUILD__ !== 'undefined') return __BF_BUILD__;
  try {
    const data = JSON.parse(readFileSync(new URL('./build.json', import.meta.url), 'utf8')) as { version: string; commit?: string };
    if (typeof data.version === 'string') return { version: data.version, ...(data.commit && /^[0-9a-f]{40}$/.test(data.commit) ? { commit: data.commit } : {}) };
  } catch { /* Running the TypeScript sources directly. */ }
  return { version: '0.2.0-dev' };
}
const buildInfo = generatorInfo();

const slug = (s: string): string => s.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'game';

const patch: Stage = async (env) => {
  if (!env.state.built) await build(env);
  await assertReleaseReady(env);
  const { project: manifest, game, adapter } = await loadAdapterContext(env);
  const anchor = env.req.anchorFile ?? game.executables[0];
  if (!anchor) throw failure('BUILD_FAILED', 'nenhum executável para usar como âncora de versão', 'passe anchorFile');
  const originalFile = await installedPatchBaseline(game.installDir, manifest.id);
  const dir = env.req.patchDir ? resolve(env.req.patchDir) : layout(env.projectDir).out;
  const outFile = join(dir, `${slug(game.title)}-${manifest.languages.target}.bfpatch`);
  await ensureCapacity([{ dir, bytes: 0 }, { dir: tmpdir(), bytes: 0 }]);
  const built = await buildPatch({
    installDir: game.installDir,
    buildDir: layout(env.projectDir).build,
    outFile,
    meta: {
      ...patchMeta(manifest, game, adapter, anchor, nowIso(env.deps)),
      ...(env.req.patchTest ? { patchId: env.jobId, name: 'TEST — ' + game.title, version: '0.0.0-test',
        disclaimer: 'Synthetic Babelforge test patch. Use only on a copy of the game.' } : {}),
    },
    ...(originalFile ? { originalFile } : {}),
    ...(env.deps.tools.genPat ? { genPat: env.deps.tools.genPat } : {}),
  });
  await writeJson(layout(env.projectDir).patchInfo, { patchFile: built.outFile, sha256: built.sha256 });
  env.state.packaged = true;
};

async function readPatchInfo(projectDir: string): Promise<z.infer<typeof PatchInfoSchema>> {
  return readRequired(layout(projectDir).patchInfo, PatchInfoSchema, 'patch');
}

const verify: Stage = async (env) => {
  if (!env.state.packaged) await patch(env);
  const [game, project] = await Promise.all([readGame(env.projectDir), readManifest(env.projectDir)]);
  const originalFile = await installedPatchBaseline(game.installDir, project.id);
  const { patchFile } = await readPatchInfo(env.projectDir);
  env.state.verification = await verifyPatchOnCopy({
    installDir: game.installDir,
    patchFile,
    patcherBin: env.deps.tools.patcherBin ?? env.deps.tools.patcherExe,
    ...(originalFile ? { originalFile } : {}),
  });
};

const installer: Stage = async (env) => {
  await assertReleaseReady(env);
  // The verification proof lives only in memory (it cannot be forged), so a resumed run re-verifies.
  if (!env.state.verification) await verify(env);
  const verification = env.state.verification;
  if (!verification) throw failure('PATCH_TEST_FAILED', 'patch não verificado');
  const manifest = await readManifest(env.projectDir);
  const game = await readGame(env.projectDir);
  const { patchFile } = await readPatchInfo(env.projectDir);
  const outFile = env.req.installerFile
    ? resolve(env.req.installerFile)
    : join(layout(env.projectDir).out, `Babelforge-${slug(game.title)}-${manifest.languages.target}-setup.exe`);
  const patchSize = (await stat(patchFile)).size;
  await ensureCapacity([{ dir: dirname(outFile), bytes: patchSize + 2_000_000 }, { dir: tmpdir(), bytes: patchSize * 2 }]);
  const built = await buildInstaller({
    patchFile,
    patcherExe: env.deps.tools.patcherExe,
    outFile,
    verification,
    ...(env.deps.tools.makensis ? { makensis: env.deps.tools.makensis } : {}),
  });
  await writeJson(layout(env.projectDir).installerInfo, { installerFile: built.outFile, sha256: built.sha256 });
};

export const STAGE_IMPL: Record<StageName, Stage> = {
  inspect, project, extract, translate, review, validate, apply, build, patch, verify, installer,
};

const InstallerInfoSchema = z.object({ installerFile: z.string() });

export async function collectArtifacts(projectDir: string): Promise<PipelineResult['artifacts']> {
  const files = layout(projectDir);
  const out: PipelineResult['artifacts'] = {};
  const exists = async (p: string): Promise<boolean> => stat(p).then(() => true, () => false);
  if (await exists(files.manifest)) out.projectManifest = files.manifest;
  const segs = await loadSegments(projectDir).catch(() => []);
  if (segs.length > 0) {
    out.segmentFiles = [...new Set(segs.map((s) => s.id.split(':')[0] ?? s.id))].map((id) =>
      join(files.translations, `${id.replace(/[^A-Za-z0-9._-]/g, '_')}.jsonl`),
    );
  }
  const p = PatchInfoSchema.safeParse(await readJson(files.patchInfo).catch(() => undefined));
  if (p.success && (await exists(p.data.patchFile))) out.patchFile = p.data.patchFile;
  const i = InstallerInfoSchema.safeParse(await readJson(files.installerInfo).catch(() => undefined));
  if (i.success && (await exists(i.data.installerFile))) out.installerFile = i.data.installerFile;
  return out;
}
