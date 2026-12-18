import { SegmentPages } from './segment-pages.js';
import { RetroWorkspace, retroFailure, type RetroFileKind } from './retro-workspace.js';
import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  CharacterSchema,
  CompatibilityReportSchema,
  GameInstallSchema,
  GlossaryEntrySchema,
  ProjectManifestSchema,
  PatchManifestSchema,
  type BfError,
  type BfErrorCode,
  type GameInstall,
  type GameRemovalInfo,
  type JobKind,
  type PipelineEvent,
  type ProjectManifest,
  type Segment,
  type SegmentStatus,
  type SegmentView,
  type ValidationContext,
} from '@babelforge/contracts';
import { ensureCapacity, qualityGroups, readiness, withProjectWrite, saveWorkspaceSegments, segmentCategory, similarApproved, toBfError, type PipelineTools, type StageName } from '@babelforge/core';
import { PathGuard } from '@babelforge/game-library';
import { buildInstaller } from '@babelforge/installer-builder';
import { readPatchPackage, verifyPatchOnCopy } from '@babelforge/patch-builder';
import { createRuntime, type Runtime } from '@babelforge/runtime';
import { validateSegments } from '@babelforge/validation';
import { atomicReplace, installedPatchBaseline, readAllSegments, writeSegments } from '@babelforge/workspace';
import { z } from 'zod';
import { SettingsError, type AiSettings } from '../ai-settings.js';
import type { EmitEvent } from './mock-core.js';
import { applyVerifiedUpdate, readInstalledTranslations, restoreTranslation } from './installed-translation.js';
import { exportProject, mergeExchange } from './project-exchange.js';
import { pseudolocalize } from './test-patch.js';
import { releaseNotes, releaseSheet } from './translation-release.js';
import type { HandlerMap } from './router.js';

/** Erro com código do contrato: o router mantém o código; a UI mostra a mensagem i18n dele. */
export class CoreError extends Error {
  constructor(
    readonly code: BfErrorCode,
    message: string,
    readonly hint?: string,
  ) {
    super(message);
    this.name = 'CoreError';
  }
}

const ok = <T>(value: T): { ok: true; value: T } => ({ ok: true, value });
const fail = (error: BfError): { ok: false; error: BfError } => ({ ok: false, error });

/** Estágios que cada tipo de job percorre (todos rodam no mesmo pipeline do core). */
export const JOB_STAGES: Record<JobKind, readonly [StageName, StageName]> = {
  // A revisão por IA só roda quando o projeto tem revisor; sem ele o estágio não faz nada.
  translate: ['extract', 'validate'],
  validate: ['validate', 'validate'],
  apply: ['apply', 'apply'],
  build: ['build', 'patch'],
  verify: ['verify', 'verify'],
  'patch-test': ['verify', 'verify'],
  installer: ['verify', 'installer'],
};

/** Teto do teste de prontidão do provider: a UI não pode ficar presa num servidor que não responde. */
export const PROVIDER_STATUS_TIMEOUT_MS = 5_000;

export interface RealCoreOptions {
  runtime: Runtime;
  /** Mesmas ferramentas usadas para criar o runtime (o instalador é montado aqui com metadados próprios). */
  tools: PipelineTools;
  /** `app.getPath('userData')`: jogos registrados e workspaces dos projetos. */
  dataDir: string;
  emit?: EmitEvent;
  /** Diálogo nativo de pasta. Só o main o abre; devolve o caminho ou null. */
  pickFolder: (title?: string) => Promise<string | null>;
  /** Escolha da IA feita na UI (arquivo + cofre). Sem ela, os canais `settings.ai.*` respondem PROVIDER_UNAVAILABLE. */
  ai?: AiSettings;
  pickRetroFile?: (kind: RetroFileKind) => Promise<string | null>;
  /** Padrão {@link PROVIDER_STATUS_TIMEOUT_MS}; os testes encurtam. */
  providerStatusTimeoutMs?: number;
}

interface RunningJob {
  ac: AbortController;
  projectDir: string;
  paused: boolean;
  done: Promise<unknown>;
}

interface SegmentIndex {
  signature: string;
  segments: Segment[];
  fileOf: Map<string, string>;
}

const slug = (s: string): string => s.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'game';

async function writeJson(file: string, data: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeArtifact(file, JSON.stringify(data, null, 2) + '\n');
}

async function writeArtifact(file: string, content: string): Promise<void> {
  await atomicReplace(file, content);
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    if (!(e instanceof SyntaxError)) throw e;
    throw new CoreError('WORKSPACE_MISSING', `unreadable file: ${file}`);
  }
}

const InspectFileSchema = z.object({ game: GameInstallSchema });
const PatchInfoSchema = z.object({ patchFile: z.string() });

/**
 * Core de produção: liga os canais IPC ao pipeline do `@babelforge/runtime`.
 * Nenhuma decisão de UI aqui; só tradução entre contrato IPC e API do core.
 */
export class RealCore {
  private readonly runtime: Runtime;
  private readonly emit: EmitEvent;
  private readonly running = new Map<string, RunningJob>();
  private readonly projectDirs = new Map<string, string>();
  private readonly creatingProjects = new Set<string>();
  private readonly installActions = new Map<string, Promise<void>>();
  private readonly pages = new SegmentPages();
  private readonly editing = new Set<string>();
  private readonly writes = new Set<Promise<unknown>>();
  private readonly segCache = new Map<string, SegmentIndex>();
  /** Jogos removidos nesta sessão sem apagar o projeto: permitem o "desfazer" (`library.restore`). */
  private readonly removed = new Map<string, GameInstall>();
  /** Pastas escolhidas pelo usuário no diálogo nativo; só dentro delas o main lê ou grava. */
  private readonly approved: string[] = [];

  private readonly retro: RetroWorkspace;

  constructor(private readonly o: RealCoreOptions) {
    this.retro = new RetroWorkspace({
      dataDir: o.dataDir, pickFolder: o.pickFolder, pickFile: o.pickRetroFile ?? (async () => null), providers: o.runtime.providers,
    });
    this.runtime = o.runtime;
    this.emit = o.emit ?? (() => undefined);
  }

  private get pipeline() {
    return this.runtime.pipeline;
  }
  private get projectsRoot(): string {
    return join(this.o.dataDir, 'projects');
  }

  /** Converte qualquer exceção em `Result` com código do contrato. */
  private async guard<T>(fallback: BfErrorCode, fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: BfError }> {
    try {
      return ok(await fn());
    } catch (e) {
      const error = toBfError(e, fallback);
      return fail({ ...error, ...(e instanceof CoreError && e.hint !== undefined ? { hint: e.hint } : {}) });
    }
  }

  private async retroResult<T>(run: () => Promise<T>) {
    try {
      return ok(await run());
    } catch (error) {
      return retroFailure(error);
    }
  }

  readonly handlers: HandlerMap = {
    'retro.pickPs3': () => this.retroResult(() => this.retro.pickPs3()),
    'retro.pickImage': () => this.retroResult(() => this.retro.pickImage()),
    'retro.profileTemplate': ({ selection }) => this.retroResult(() => this.retro.template(selection)),
    'retro.importProfile': ({ selection, targetLanguage }) => this.retroResult(() => this.retro.importProfile(selection, targetLanguage)),
    'retro.list': () => this.retroResult(() => this.retro.list()),
    'retro.get': ({ id }) => this.retroResult(() => this.retro.get(id)),
    'retro.translateBatch': ({ id, providerId, cursor }) => this.retroResult(() => this.retro.translateBatch(id, providerId, cursor)),
    'retro.edit': ({ id, segmentId, target }) => this.retroResult(() => this.retro.edit(id, segmentId, target)),
    'retro.export': ({ id }) => this.retroResult(() => this.retro.export(id)),
    'retro.launch': ({ id }) => this.retroResult(() => this.retro.launch(id)),
    'library.scan': (req) =>
      this.guard('GAME_NOT_FOUND', async () => {
        // Só o scanner manual existe hoje; as lojas entram quando o runtime injetar scanners.
        const recovery = req.recover ? await this.recoverGames() : undefined;
        const all = [...(await this.loadGames()).values()];
        const wanted: readonly string[] | undefined = req.stores;
        return { ...(recovery ? { recovery } : {}), games: wanted ? all.filter((g) => wanted.includes(g.store)) : all };
      }),

    'library.addManual': (req) =>
      this.guard('GAME_NOT_FOUND', async () => {
        await this.assertApproved(req.path);
        const r = await this.pipeline.scan(req.path);
        if (!r.ok) throw new CoreError(r.error.code, r.error.message, r.error.hint);
        const game = r.value[0];
        if (!game) throw new CoreError('GAME_NOT_FOUND', 'no game registered');
        await this.changeGames((games) => { games.set(game.id, game); });
        return game;
      }),

    'library.translationStatus': (req) =>
      this.guard('SIDECAR_FAILED', async () => this.translationStatus(await this.gameById(req.gameId), req.verify)),

    'library.updateTranslation': (req) =>
      this.guard('BUILD_FAILED', async () => {
        const game = await this.gameById(req.gameId);
        return this.changeInstalledTranslation(game, req.patchId, async (projectDir, root, bin) => {
          const project = await this.readManifest(projectDir);
          if (project.id !== req.patchId || project.gameId !== game.id) {
            throw new CoreError('PATCH_CONFLICT', 'installed translation belongs to another project');
          }
          const inspected = InspectFileSchema.parse(await readJson(join(projectDir, '.babelforge', 'inspect.json'))).game;
          if (await realpath(inspected.installDir) !== root) {
            throw new CoreError('PATCH_CONFLICT', 'project belongs to another installation');
          }
          await ensureCapacity([{ dir: root, bytes: 0 }, { dir: tmpdir(), bytes: 0 }]);
          const scratch = await mkdtemp(join(tmpdir(), 'bf-library-patch-'));
          try {
            const built = await this.pipeline.run({ projectDir, from: 'validate', to: 'patch' });
            if (!built.ok) throw new CoreError(built.error.code, built.error.message, built.error.hint);
            const patchFile = built.value.artifacts.patchFile;
            if (!patchFile || !(await PathGuard.isInside(join(projectDir, 'out'), patchFile))) {
              throw new CoreError('BUILD_FAILED', 'patch package missing');
            }
            const bytes = (await stat(patchFile)).size;
            await ensureCapacity([{ dir: root, bytes: bytes * 2 }, { dir: scratch, bytes }]);
            const snapshot = join(scratch, 'update.bfpatch');
            await copyFile(patchFile, snapshot);
            await applyVerifiedUpdate(bin, root, req.patchId, snapshot);
          } finally {
            this.segCache.delete(projectDir);
            await rm(scratch, { recursive: true, force: true });
          }
        });
      }),

    'library.restoreTranslation': (req) =>
      this.guard('SIDECAR_FAILED', async () => {
        const game = await this.gameById(req.gameId);
        return this.changeInstalledTranslation(game, req.patchId, (_projectDir, root, bin) =>
          restoreTranslation(bin, root, req.patchId));
      }),

    'report.locate': (req) =>
      this.guard('WORKSPACE_MISSING', async () => {
        const dir = await this.projectDirOf(req.patchId);
        const project = await this.readManifest(dir);
        const game = await this.gameById(project.gameId);
        const { segments } = await this.segmentIndex(dir);
        const exact = req.segmentId && segments.find((segment) => segment.id === req.segmentId && segment.status !== 'orphaned');
        if (exact) {
          const match = req.sourceHash && req.sourceHash !== exact.sourceHash ? 'changed' as const : 'exact' as const;
          return { project, game, match, segmentId: exact.id };
        }
        const query = req.query?.toLowerCase();
        if (query) {
          const found = segments.filter((segment) => segment.status !== 'orphaned' &&
            [segment.source, segment.target].some((text) => text.toLowerCase().includes(query)));
          const identical = found.filter((segment) => [segment.source, segment.target].some((text) => text.trim().toLowerCase() === query));
          const candidates = identical.length ? identical : found;
          if (candidates.length === 1) {
            const match = req.segmentId ? 'changed' as const : 'exact' as const;
            return { project, game, match, segmentId: candidates[0]!.id };
          }
          return { project, game, match: candidates.length ? 'ambiguous' as const : 'not-found' as const, query: req.query! };
        }
        return { project, game, match: 'not-found' as const };
      }),

    'library.removePreview': (req) =>
      this.guard('GAME_NOT_FOUND', async () => this.removalInfo(await this.gameById(req.gameId))),

    'library.remove': (req) =>
      this.guard('GAME_NOT_FOUND', async () => {
        // Regra de ouro: a pasta do jogo nunca é tocada. Só o registro do app (e, se pedido, o workspace do app).
        const game = await this.gameById(req.gameId);
        const info = await this.removalInfo(game);
        if (info.jobRunning) {
          throw new CoreError('JOB_ALREADY_RUNNING', 'a job is running for this game', 'wait for it to finish or cancel it');
        }
        const projectDir = this.projectDirOfGame(game);
        return withProjectWrite(projectDir, async () => {
          this.assertIdle(projectDir);
          const data = this.runtime.projectData;
          const pending = !!data?.pending().includes(projectDir);
          if (!req.deleteProject && pending) throw new CoreError('WORKSPACE_MISSING', 'Complete the interrupted removal first');
          const projectDeleted = req.deleteProject && (pending || info.hasProject);
          if (projectDeleted) {
            if (!data) throw new CoreError('WORKSPACE_MISSING', 'Cannot clear project state');
            const exists = await stat(projectDir).then(() => true, (error: NodeJS.ErrnoException) => {
              if (error.code !== 'ENOENT') throw error;
              return false;
            });
            if (exists && !(await PathGuard.isInside(this.projectsRoot, projectDir))) {
              throw new CoreError('PATH_NOT_APPROVED', 'Project outside app data');
            }
            if (!pending && (await this.readManifest(projectDir)).id !== info.projectId) {
              throw new CoreError('EDIT_CONFLICT', 'Project changed during removal');
            }
            data.erase(projectDir, req.clearLegacyCache === true);
            if (exists) await rm(projectDir, { recursive: true, force: true });
            this.pages.clear();
          }
          this.segCache.delete(projectDir);
          for (const [id, dir] of this.projectDirs) if (dir === projectDir) this.projectDirs.delete(id);
          await this.changeGames((games) => { games.delete(game.id); });
          if (projectDeleted) {
            data!.finish(projectDir);
            this.removed.delete(game.id);
          } else this.removed.set(game.id, game);
          return { projectDeleted, canRestore: !projectDeleted };
        });
      }),

    'library.restore': (req) =>
      this.guard('GAME_NOT_FOUND', async () => {
        const game = this.removed.get(req.gameId);
        if (!game) throw new CoreError('GAME_NOT_FOUND', `nothing to restore for ${req.gameId}`);
        await this.changeGames((games) => { games.set(game.id, game); });
        this.removed.delete(game.id);
        return game;
      }),

    'project.inspect': (req) =>
      this.guard('ENGINE_UNKNOWN', async () => {
        const game = await this.gameById(req.gameId);
        const r = await this.pipeline.inspect(game.installDir, undefined, req.targetLang);
        if (!r.ok) throw new CoreError(r.error.code, r.error.message, r.error.hint);
        return { ...r.value.report, gameId: game.id };
      }),

    'project.create': (req) =>
      this.guard('WORKSPACE_MISSING', async () => {
        const game = await this.gameById(req.gameId);
        const projectDir = this.projectDirOfGame(game);
        this.assertIdle(projectDir);
        return withProjectWrite(projectDir, async () => {
          this.requireAvailable(projectDir);
          if (this.projectDirOfGame(await this.gameById(req.gameId)) !== projectDir) {
            throw new CoreError('GAME_NOT_FOUND', 'Library link changed');
          }
          this.creatingProjects.add(projectDir);
          try {
            const saved = await readJson(join(projectDir, 'babelforge.project.json'));
            if (saved !== undefined) {
              const manifest = ProjectManifestSchema.parse(saved);
              if (manifest.adapterId !== req.adapterId) {
                throw new CoreError('ADAPTER_UNAVAILABLE', 'the saved project uses a different adapter');
              }
              if (manifest.languages.source !== req.sourceLang || manifest.languages.target !== req.targetLang) {
                throw new CoreError('VALIDATION_FAILED', 'the saved project uses different languages');
              }
              this.projectDirs.set(manifest.id, projectDir);
              return manifest;
            }
            const r = await this.pipeline.run({
              projectDir,
              gamePath: game.installDir,
              languages: { source: req.sourceLang, target: req.targetLang },
              ...(req.providerChain[0] !== undefined ? { provider: req.providerChain[0] } : {}),
              to: 'project',
            });
            if (!r.ok) throw new CoreError(r.error.code, r.error.message, r.error.hint);
            const current = await this.readManifest(projectDir);
            if (current.adapterId !== req.adapterId) {
              throw new CoreError('ADAPTER_UNAVAILABLE', `adapter ${req.adapterId} does not match the detected one`);
            }
            const manifest = ProjectManifestSchema.parse({
              ...current,
              name: req.name,
              languages: { ...current.languages, source: req.sourceLang, target: req.targetLang },
              translation: { ...current.translation, providerChain: req.providerChain },
              updatedAt: new Date().toISOString(),
            });
            await writeJson(join(projectDir, 'babelforge.project.json'), manifest);
            this.projectDirs.set(manifest.id, projectDir);
            return manifest;
          } finally {
            this.creatingProjects.delete(projectDir);
          }
        });
      }),

    'project.open': (req) =>
      this.guard('WORKSPACE_MISSING', async () => this.readManifest(await this.projectDirOf(req.projectId))),

    'project.export': (req) =>
      this.guard('VALIDATION_FAILED', async () => {
        const projectDir = await this.projectDirOf(req.projectId);
        this.assertIdle(projectDir);
        return withProjectWrite(projectDir, async () => {
          const output = resolve(req.outputDir);
          if (!isAbsolute(req.outputDir) || !this.approved.includes(output) || !(await PathGuard.isInside(output, output))) {
            throw new CoreError('PATH_NOT_APPROVED', 'choose an export folder');
          }
          const ctx = await this.validationContext(projectDir);
          const { segments } = await this.segmentIndex(projectDir);
          return { path: await exportProject(projectDir, output, req.format, ctx.project, segments, ctx.glossary) };
        });
      }),

    'project.import': (req) =>
      this.guard('VALIDATION_FAILED', async () => {
        const dir = await this.projectDirOf(req.projectId);
        this.assertIdle(dir);
        return withProjectWrite(dir, async () => {
          this.creatingProjects.add(dir);
          try {
            const { segments, fileOf } = await this.segmentIndex(dir);
            let baseline = segments;
            if (!baseline.length) {
              const fresh = await this.pipeline.previewSegments(dir);
              if (!fresh.ok) throw new CoreError(fresh.error.code, fresh.error.message);
              baseline = fresh.value;
            }
            const merged = await mergeExchange(dir, req.document, await this.validationContext(dir), baseline);
            if (!req.apply) return merged.summary;
            if (!segments.length && merged.summary.applicable) {
              await saveWorkspaceSegments(dir, merged.segments);
            } else if (segments.length) {
              const changed = new Set(merged.segments.filter((segment, i) => segment !== baseline[i]).map((segment) => fileOf.get(segment.id)));
              for (const file of changed) {
                if (!file) throw new CoreError('WORKSPACE_MISSING', 'missing segment file');
                await writeSegments(file, merged.segments.filter((segment) => fileOf.get(segment.id) === file));
              }
            }
            if (merged.summary.glossaryAdded) await writeJson(join(dir, 'glossary.json'), merged.glossary);
            return merged.summary;
          } finally {
            this.segCache.delete(dir);
            this.creatingProjects.delete(dir);
          }
        });
      }),

    'project.usage': (req) =>
      this.guard('WORKSPACE_MISSING', async () => {
        const dir = await this.projectDirOf(req.projectId);
        const meter = this.runtime.meter;
        if (!meter) throw new CoreError('WORKSPACE_MISSING', 'Usage store unavailable');
        if (req.limit !== undefined || req.acknowledge) {
          this.assertIdle(dir);
          await withProjectWrite(dir, async () => {
            if (req.limit !== undefined) meter.setLimit(dir, req.limit);
            if (req.acknowledge) meter.acknowledge(dir);
          });
        }
        return meter.summary(dir);
      }),

    'project.plan': (req) =>
      this.guard('WORKSPACE_MISSING', async () => {
        const projectDir = await this.projectDirOf(req.projectId);
        this.assertIdle(projectDir);
        const result = await this.pipeline.plan(projectDir, req.scope);
        if (!result.ok) throw new CoreError(result.error.code, result.error.message);
        return result.value;
      }),

    'project.refresh': (req) =>
      this.guard('WORKSPACE_MISSING', async () => {
        const projectDir = await this.projectDirOf(req.projectId);
        this.assertIdle(projectDir);
        this.creatingProjects.add(projectDir);
        try {
          const result = await this.pipeline.plan(projectDir, undefined, true);
          if (!result.ok) throw new CoreError(result.error.code, result.error.message);
          this.segCache.delete(projectDir);
          return result.value;
        } finally {
          this.creatingProjects.delete(projectDir);
        }
      }),

    'job.recoverable': (req) =>
      this.guard('WORKSPACE_MISSING', async () => {
        const projectDir = await this.projectDirOf(req.projectId);
        const latest = this.pipeline.jobs.list(projectDir).find((job) =>
          job.stage === 'extract' || job.stage === 'translate' || job.stage === 'review' || job.stage === 'validate');
        return { jobId: latest && latest.status !== 'completed' && !this.running.has(latest.id)
          && (latest.stage === 'extract' || latest.stage === 'translate') ? latest.id : null };
      }),

    'job.start': (req) =>
      this.guard('WORKSPACE_MISSING', async () => {
        const projectDir = await this.projectDirOf(req.projectId);
        this.assertIdle(projectDir);
        const [from, to] = JOB_STAGES[req.kind];
        const jobId = randomUUID();
        this.launch(jobId, projectDir, (opts) => this.pipeline.run({ projectDir, from, to, jobId, ...(req.scope && req.kind === 'translate' ? { scope: req.scope } : {}) }, opts));
        return { jobId };
      }),

    'job.cancel': (req) =>
      this.guard('CANCELLED', async () => {
        const job = this.running.get(req.jobId);
        if (!job) return { cancelled: false };
        job.ac.abort();
        return { cancelled: true };
      }),

    'job.pause': (req) =>
      this.guard('CANCELLED', async () => {
        const job = this.running.get(req.jobId);
        if (!job) return { paused: false };
        job.paused = true;
        job.ac.abort();
        return { paused: true };
      }),

    'job.resume': (req) =>
      this.guard('WORKSPACE_MISSING', async () => {
        const view = this.pipeline.jobs.get(req.jobId);
        if (!view) throw new CoreError('WORKSPACE_MISSING', `job not found: ${req.jobId}`);
        if (this.running.has(req.jobId)) throw new CoreError('JOB_ALREADY_RUNNING', 'job is already running');
        if (view.status === 'completed') return { resumed: false };
        this.assertIdle(view.projectDir);
        this.launch(req.jobId, view.projectDir, (opts) => this.pipeline.resume(req.jobId, opts));
        return { resumed: true };
      }),

    'segments.list': (req) =>
      this.guard('WORKSPACE_MISSING', async () => {
        const projectDir = await this.projectDirOf(req.projectId);
        const ctx = await this.validationContext(projectDir);
        if (!req.category && !req.search?.trim() && !req.blockingOnly && !req.exact && !req.file && !req.review) {
          const page = await this.pages.page(projectDir, req.offset, req.limit, req.status);
          return { ...page, offset: req.offset, segments: page.segments.map(s => toView({ ...s, issues: validateSegments([s], ctx) })) };
        }
        const index = await this.segmentIndex(projectDir);
        const counts: Partial<Record<SegmentStatus, number>> = {};
        for (const s of index.segments) counts[s.status] = (counts[s.status] ?? 0) + 1;
        const q = req.search?.trim().toLowerCase();
        const hits = index.segments.filter(s => {
          if ((req.exact && s.id !== req.exact) || (req.file && s.context.file !== req.file)
            || (req.status && s.status !== req.status) || (req.category && segmentCategory(s) !== req.category)) return false;
          if (q && ![s.id, s.source, s.target, s.context.file, s.context.scene, s.context.speaker].some(v => v?.toLowerCase().includes(q))) return false;
          if (!req.review && !req.blockingOnly) return true;
          const issues = validateSegments([s], ctx);
          const invalid = s.status === 'blocked' || issues.some(i => i.severity === 'error');
          if (req.blockingOnly && !invalid) return false;
          if (req.review === 'pending') return s.status !== 'orphaned' && (!s.target.trim() || invalid || !['translated','reviewed'].includes(s.status));
          if (req.review === 'needs-review') return !invalid && !!s.target.trim() && ['translated','draft'].includes(s.status);
          if (req.review === 'possible-copy') return s.status !== 'reviewed' && issues.some(i => i.rule === 'untranslated-copy');
          if (req.review === 'ai-review') return issues.some(i => i.rule === 'ai-review');
          return true;
        });
        // Avisos atuais da página (glossário, revisão por IA com sugestão...), como no segments.update.
        const page = hits.slice(req.offset, req.offset + req.limit).map((s) => toView({ ...s, issues: validateSegments([s], ctx) }));
        return { total: hits.length, offset: req.offset, segments: page, counts };
      }),

    'segments.suggest': (req) =>
      this.guard('WORKSPACE_MISSING', async () => {
        const dir = await this.projectDirOf(req.projectId);
        if (req.aiPreview) {
          this.assertIdle(dir);
          const pending = this.pipeline.previewTarget(dir, req.segmentId, req.aiPreview, AbortSignal.timeout(180_000));
          this.writes.add(pending);
          try {
            const result = await pending;
            if (!result.ok) throw new CoreError(result.error.code, result.error.message);
            return { target: result.value };
          } finally { this.writes.delete(pending); }
        }
        const { segments } = await this.segmentIndex(dir);
        const wanted = segments.find((segment) => segment.id === req.segmentId);
        if (!wanted) throw new CoreError('WORKSPACE_MISSING', 'segment not found');
        const target = similarApproved(segments, wanted);
        return target === undefined ? {} : { target };
      }),

    'segments.update': (req) =>
      this.guard('WORKSPACE_MISSING', async () => {
        const projectDir = await this.projectDirOf(req.projectId);
        this.assertIdle(projectDir);
        const key = JSON.stringify([projectDir, req.segmentId]);
        if (this.editing.has(key)) throw new CoreError('EDIT_CONFLICT', 'Concurrent edit');
        this.editing.add(key);
        const write = withProjectWrite(projectDir, async () => {
          this.assertIdle(projectDir);
          const ctx = await this.validationContext(projectDir);
          const next = await this.pages.edit(projectDir, req.segmentId, (seg) => {
            if ((req.expectedTarget !== undefined && seg.target !== req.expectedTarget)
              || (req.expectedSourceHash !== undefined && seg.sourceHash !== req.expectedSourceHash)) {
              throw new CoreError('EDIT_CONFLICT', 'Reload the segment');
            }
            const issues = validateSegments([{ ...seg, target: req.target, status: 'reviewed' }], ctx);
            const { issues: _old, ...rest } = seg;
            void _old;
            return {
              ...rest, target: req.target, status: issues.some(i => i.severity === 'error') ? 'draft' : 'reviewed',
              reviewedBy: 'user',
              ...(seg.target && seg.target !== req.target
                ? { history: [{ target: seg.target, at: new Date().toISOString() }, ...(seg.history ?? [])].slice(0, 10) }
                : {}),
              ...(issues.length > 0 ? { issues } : {}),
            };
          });
          this.segCache.delete(projectDir);
          return { segment: toView(next), issues: next.issues ?? [] };
        }, true);
        this.writes.add(write);
        try { return await write; }
        finally { this.writes.delete(write); this.editing.delete(key); }
      }),

    'dialog.pickFolder': (req) =>
      this.guard('GAME_NOT_FOUND', async () => {
        const path = await this.o.pickFolder(req.title);
        if (path !== null) this.approved.push(resolve(path));
        return { path };
      }),

    'validation.list': (req) =>
      this.guard('WORKSPACE_MISSING', async () => {
        const projectDir = await this.projectDirOf(req.projectId);
        const index = await this.segmentIndex(projectDir);
        const active = index.segments.filter(s => s.status !== 'orphaned');
        const issues = validateSegments(active, await this.validationContext(projectDir));
        const inspection = z.object({ report: CompatibilityReportSchema })
          .safeParse(await readJson(join(projectDir, '.babelforge', 'inspect.json')));
        return {
          issues, coverage: readiness(active, issues), groups: qualityGroups(active, issues),
          ...(inspection.success ? { inventory: inspection.data.report } : {}),
        };
      }),

    'project.updateSettings': (req) =>
      this.guard('WORKSPACE_MISSING', async () => {
        const projectDir = await this.projectDirOf(req.projectId);
        this.assertIdle(projectDir);
        return withProjectWrite(projectDir, async () => {
          const current = await this.readManifest(projectDir);
          const { reviewer: _old, ...translation } = current.translation;
          void _old;
          const reviewer = req.reviewer === undefined ? current.translation.reviewer : (req.reviewer ?? undefined);
          const manifest = ProjectManifestSchema.parse({
            ...current,
            translation: {
              ...translation,
              ...(req.translator !== undefined ? { providerChain: [req.translator] } : {}),
              ...(reviewer !== undefined ? { reviewer } : {}),
              ...(req.styleGuide !== undefined ? { styleGuide: req.styleGuide } : {}),
            },
            updatedAt: new Date().toISOString(),
          });
          await writeJson(join(projectDir, 'babelforge.project.json'), manifest);
          return manifest;
        });
      }),

    'glossary.list': (req) =>
      this.guard('WORKSPACE_MISSING', async () => {
        const r = await this.pipeline.glossary.list(await this.projectDirOf(req.projectId));
        if (!r.ok) throw new CoreError(r.error.code, r.error.message, r.error.hint);
        return r.value;
      }),

    'glossary.suggest': (req) =>
      this.guard('PROVIDER_UNAVAILABLE', async () => {
        const projectDir = await this.projectDirOf(req.projectId);
        this.assertIdle(projectDir);
        return withProjectWrite(projectDir, async () => {
          // O glossário vem antes da tradução: extrai os textos se ainda não foram extraídos (incremental).
          const extracted = await this.pipeline.run({ projectDir, from: 'extract', to: 'extract' });
          if (!extracted.ok) throw new CoreError(extracted.error.code, extracted.error.message, extracted.error.hint);
          this.segCache.delete(projectDir);
          const r = await this.pipeline.glossary.suggest(projectDir, req.providerId);
          if (!r.ok) throw new CoreError(r.error.code, r.error.message, r.error.hint);
          return r.value;
        });
      }),

    'glossary.accept': (req) =>
      this.guard('WORKSPACE_MISSING', async () => {
        const projectDir = await this.projectDirOf(req.projectId);
        this.assertIdle(projectDir);
        return withProjectWrite(projectDir, async () => {
          const r = await this.pipeline.glossary.accept(projectDir, req.terms);
          if (!r.ok) throw new CoreError(r.error.code, r.error.message, r.error.hint);
          this.segCache.delete(projectDir);
          return r.value;
        });
      }),

    'glossary.save': (req) =>
      this.guard('VALIDATION_FAILED', async () => {
        const projectDir = await this.projectDirOf(req.projectId);
        this.assertIdle(projectDir);
        return withProjectWrite(projectDir, async () => {
          const r = await this.pipeline.glossary.save(projectDir, req.entries);
          if (!r.ok) throw new CoreError(r.error.code, r.error.message, r.error.hint);
          return { glossary: r.value };
        });
      }),

    'provider.status': (req) =>
      this.guard('PROVIDER_UNAVAILABLE', async () => {
        const provider = this.o.runtime.providers(req.providerId);
        if (!provider) return { providerId: req.providerId, status: 'unconfigured' as const };
        const health = await provider.healthCheck(AbortSignal.timeout(this.o.providerStatusTimeoutMs ?? PROVIDER_STATUS_TIMEOUT_MS));
        // Só o estado e o nome público do modelo saem do main; base URL e key ficam aqui.
        if (!health.ok) {
          if (health.error.code === 'TEMP_WORKSPACE_UNAVAILABLE') {
            throw new CoreError(health.error.code, health.error.message);
          }
          return { providerId: req.providerId, status: 'unreachable' as const };
        }
        const { model, modelAvailable } = health.value;
        if (req.probe && provider.info.kind === 'cli-agent') {
          const batchId = randomUUID();
          const test = await provider.translate({ batchId, sourceLang: 'en', targetLang: 'pt-BR', glossary: [], characters: [],
            segments: [{ id: 'probe', source: 'Start game', context: { file: 'synthetic.txt' }, protectedTokens: [] }],
          }, AbortSignal.timeout(60_000));
          if (!test.ok) throw new CoreError(test.error.code, 'Provider test failed');
          if (test.value.batchId !== batchId || test.value.items.length !== 1 || test.value.items[0]?.id !== 'probe'
            || !test.value.items[0].target.trim()) throw new CoreError('PROVIDER_BAD_RESPONSE', 'Invalid probe response');
          return { providerId: req.providerId, model: test.value.model, status: 'ready' as const, session: 'verified' as const };
        }
        return { providerId: req.providerId, model, ...(provider.info.kind === 'cli-agent' ? { session: 'unverified' as const } : {}),
          status: modelAvailable === false ? ('model_missing' as const) : ('ready' as const) };
      }),

    'settings.ai.get': () => this.guard('PROVIDER_UNAVAILABLE', async () => this.aiSettings().view()),

    'settings.ai.save': (req) => this.guard('PROVIDER_UNAVAILABLE', async () => this.settingsCall(() => this.aiSettings().save(req))),

    'provider.models': (req) =>
      this.guard('PROVIDER_UNAVAILABLE', async () => ({ models: await this.settingsCall(() => this.aiSettings().listModels(req.baseUrl)) })),

    'installer.testPatch': (req) =>
      this.guard('INSTALLER_FAILED', async () => {
        await this.assertApproved(req.outputDir);
        const projectDir = await this.projectDirOf(req.projectId);
        this.assertIdle(projectDir);
        return withProjectWrite(projectDir, async () => {
          const manifest = await this.readManifest(projectDir);
          const source = await this.pipeline.previewSegments(projectDir);
          if (!source.ok) throw new CoreError(source.error.code, source.error.message);
          const candidates = source.value.filter((segment) => segment.status !== 'orphaned'
            && (!req.category || segmentCategory(segment) === req.category));
          const chosen = candidates.slice(0, 1000).map((segment): Segment => ({
            id: segment.id, source: segment.source, sourceHash: segment.sourceHash, protectedTokens: segment.protectedTokens,
            context: segment.context, tokenProfile: segment.tokenProfile, status: 'translated', target: pseudolocalize(segment),
          }));
          if (!chosen.length) throw new CoreError('VALIDATION_FAILED', 'No text matched the test patch selection');
          const scratch = await mkdtemp(join(tmpdir(), 'bf-synthetic-install-'));
          const runtime = createRuntime({ dbPath: ':memory:', tools: this.o.tools, providerFactory: () => undefined });
          try {
            await mkdir(join(scratch, '.babelforge'));
            await copyFile(join(projectDir, '.babelforge', 'inspect.json'), join(scratch, '.babelforge', 'inspect.json'));
            await writeJson(join(scratch, 'babelforge.project.json'), { ...manifest, name: 'TEST — ' + manifest.gameTitle });
            await saveWorkspaceSegments(scratch, chosen);
            const output = join(resolve(req.outputDir), 'Babelforge-TEST-' + slug(manifest.gameTitle) + '-' + randomUUID().slice(0, 8) + '.exe');
            const result = await runtime.pipeline.run({
              projectDir: scratch, from: 'apply', to: 'installer', installerFile: output, patchTest: true,
            });
            if (!result.ok) throw new CoreError(result.error.code, result.error.message);
            if (!result.value.artifacts.installerFile) throw new CoreError('INSTALLER_FAILED', 'Test installer missing');
            return { installerPath: result.value.artifacts.installerFile, segments: chosen.length, total: candidates.length };
          } finally {
            runtime.close();
            await rm(scratch, { recursive: true, force: true });
          }
        });
      }),

    'installer.build': (req) =>
      this.guard('INSTALLER_FAILED', async () => {
        await this.assertApproved(req.outputDir);
        const projectDir = await this.projectDirOf(req.projectId);
        this.assertIdle(projectDir);
        return withProjectWrite(projectDir, async () => {
          this.creatingProjects.add(projectDir);
          try {
            await ensureCapacity([{ dir: req.outputDir, bytes: 2_000_000 }, { dir: tmpdir(), bytes: 0 }]);
            const manifest = await this.readManifest(projectDir);
            const game = InspectFileSchema.parse(await readJson(join(projectDir, '.babelforge', 'inspect.json'))).game;

            // Autores e licença entram no manifesto do projeto; o patch é regerado com eles.
            await writeJson(
              join(projectDir, 'babelforge.project.json'),
              ProjectManifestSchema.parse({
                ...manifest,
                credits: { authors: req.authors, translationLicense: req.license },
                updatedAt: new Date().toISOString(),
              }),
            );
            // O patch revalida o workspace, que pode ter sido editado desde a tradução.
            const patched = await this.pipeline.run({ projectDir, from: 'validate', to: 'patch' });
            if (!patched.ok) throw new CoreError(patched.error.code, patched.error.message, patched.error.hint);
            const { patchFile } = PatchInfoSchema.parse(await readJson(join(projectDir, '.babelforge', 'patch.json')));

            const patchSize = (await stat(patchFile)).size;
            await ensureCapacity([{ dir: req.outputDir, bytes: patchSize + 2_000_000 }, { dir: tmpdir(), bytes: patchSize * 2 }]);
            const originalFile = await installedPatchBaseline(game.installDir, manifest.id);
            const verification = await verifyPatchOnCopy({
              installDir: game.installDir,
              patchFile,
              patcherBin: this.o.tools.patcherBin ?? this.o.tools.patcherExe,
              ...(originalFile ? { originalFile } : {}),
            });
            const built = await buildInstaller({
              patchFile,
              patcherExe: this.o.tools.patcherExe,
              outFile: join(resolve(req.outputDir), `Babelforge-${slug(game.title)}-${manifest.languages.target}-setup.exe`),
              meta: { title: req.title, authors: req.authors },
              verification,
              ...(this.o.tools.makensis ? { makensis: this.o.tools.makensis } : {}),
            });
            const previousPath = join(projectDir, '.babelforge', 'last-release.json');
            const previous = PatchManifestSchema.safeParse(await readJson(previousPath).catch(() => undefined));
            const patch = (await readPatchPackage(patchFile)).manifest;
            const releasePath = built.outFile.replace(/\.exe$/i, '.release.txt');
            const metadataPath = built.outFile.replace(/\.exe$/i, '.release.json');
            const sheet = releaseSheet(patch, built.outFile, built.sha256, previous.success ? previous.data : undefined);
            await writeArtifact(releasePath, releaseNotes(sheet));
            await writeJson(metadataPath, sheet);
            await writeJson(previousPath, patch);
            return { installerPath: built.outFile, sha256: built.sha256, releasePath, metadataPath };
          } finally {
            this.creatingProjects.delete(projectDir);
          }
        });
      }),
  };

  /** Cancela jobs em andamento, espera terminarem e fecha o SQLite. */
  async dispose(): Promise<void> {
    for (const job of this.running.values()) job.ac.abort();
    await Promise.allSettled([...this.running.values()].map((j) => j.done).concat([...this.installActions.values()]));
    await Promise.allSettled(this.writes);
    this.pages.clear();
    await this.retro.dispose();
    this.runtime.close();
  }

  // --- jobs ---------------------------------------------------------------

  private launch(
    jobId: string,
    projectDir: string,
    run: (opts: { signal: AbortSignal; onEvent: (e: PipelineEvent) => void }) => Promise<unknown>,
  ): void {
    const ac = new AbortController();
    const job: RunningJob = { ac, projectDir, paused: false, done: Promise.resolve() };
    this.running.set(jobId, job);
    job.done = run({
      signal: ac.signal,
      onEvent: (e) => {
        // O job sai de `running` ANTES do evento terminal chegar à UI: quem reage a
        // `job.finished` (ex.: retomar/iniciar outro job) não pode cair em "já rodando".
        if (e.type === 'job.finished' && this.running.get(jobId) === job) {
          this.running.delete(jobId);
          this.segCache.delete(projectDir);
        }
        // Pausa = cancelamento retomável; a dica deixa a UI diferenciar os dois.
        if (e.type === 'job.finished' && job.paused && e.error?.code === 'CANCELLED') {
          this.emit('pipeline', { ...e, error: { ...e.error, hint: 'paused' } });
        } else {
          this.emit('pipeline', e);
        }
      },
    })
      .catch(() => undefined)
      .finally(() => {
        if (this.running.get(jobId) === job) this.running.delete(jobId);
        this.segCache.delete(projectDir);
      });
  }

  private assertIdle(projectDir: string): void {
    if (this.creatingProjects.has(projectDir)) throw new CoreError('JOB_ALREADY_RUNNING', 'a project is being created');
    for (const job of this.running.values()) {
      if (job.projectDir === projectDir) throw new CoreError('JOB_ALREADY_RUNNING', 'a job is already running for this project');
    }
  }

  // --- jogos e projetos ---------------------------------------------------

  private async loadGames(): Promise<Map<string, GameInstall>> {
    return withProjectWrite(this.o.dataDir, async () => {
      const file = join(this.o.dataDir, 'games.json');
      const schema = z.array(GameInstallSchema).refine(rows => new Set(rows.map(g => g.id)).size === rows.length);
      const read = async (path: string) => {
        try {
          const raw = await readJson(path);
          return raw === undefined ? undefined : schema.parse(raw);
        } catch (e) {
          if (!(e instanceof CoreError || e instanceof z.ZodError)) throw e;
          return null;
        }
      };
      let games = await read(file);
      if (!games) {
        const backup = await read(file + '.bak');
        if (backup) {
          if (games === null) await copyFile(file, file + '.' + randomUUID() + '.damaged');
          await writeJson(file, backup);
          games = backup;
        } else {
          if (games === null || backup === null || (await this.projectFolders()).length || (await readJson(file + '.count')) !== undefined) {
            throw new CoreError('LIBRARY_DAMAGED', 'Cannot load the library safely');
          }
          games = [];
        }
      }
      return new Map(games.map(g => [g.id, g]));
    }, true);
  }

  private async projectFolders() {
    return readdir(this.projectsRoot, { withFileTypes: true }).then(entries => entries.filter(e => e.isDirectory()),
      (e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e; return []; });
  }

  private async recoverGames() {
    return withProjectWrite(this.o.dataDir, async () => {
      const file = join(this.o.dataDir, 'games.json');
      const known = z.number().int().nonnegative().safeParse(await readJson(file + '.count').catch(() => undefined));
      const games = new Map<string, GameInstall>();
      for (const path of [file, file + '.bak']) {
        let rows: GameInstall[] | undefined;
        try {
          const raw = await readJson(path);
          if (raw !== undefined) rows = z.array(GameInstallSchema).parse(raw);
        } catch (e) {
          if (!(e instanceof CoreError || e instanceof z.ZodError)) throw e;
          await copyFile(path, path + '.' + randomUUID() + '.damaged');
        }
        if (rows && !games.size) for (const game of rows) games.set(game.id, game);
      }
      const pending = new Set(this.runtime.projectData?.pending());
      let skipped = 0;
      for (const entry of await this.projectFolders()) {
        const dir = join(this.projectsRoot, entry.name);
        if (pending.has(dir)) continue;
        const manifest = await this.readManifest(dir).catch(() => undefined);
        const report = InspectFileSchema.safeParse(await readJson(join(dir, '.babelforge', 'inspect.json')).catch(() => undefined));
        if (manifest && report.success && manifest.gameId === report.data.game.id && dir === this.projectDirOfGame(report.data.game)) {
          games.set(report.data.game.id, report.data.game);
        } else skipped++;
      }
      for (const [id, game] of games) if (pending.has(this.projectDirOfGame(game))) games.delete(id);
      if (!games.size && !known.success) throw new CoreError('LIBRARY_DAMAGED', 'No recoverable project links');
      await writeJson(file, [...games.values()]);
      await writeJson(file + '.bak', [...games.values()]);
      await writeJson(file + '.count', games.size);
      return { recovered: games.size, unresolved: known.success ? Math.max(skipped, known.data - games.size) : null };
    });
  }

  private async changeGames(change: (games: Map<string, GameInstall>) => void): Promise<void> {
    await withProjectWrite(this.o.dataDir, async () => {
      const games = await this.loadGames();
      change(games);
      const file = join(this.o.dataDir, 'games.json');
      const snapshot = [...games.values()];
      await writeJson(file, snapshot);
      const verified = z.array(GameInstallSchema).parse(await readJson(file));
      await writeJson(file + '.bak', verified);
      await writeJson(file + '.count', verified.length);
    }, true);
  }

  private aiSettings(): AiSettings {
    if (!this.o.ai) throw new CoreError('PROVIDER_UNAVAILABLE', 'AI settings are not available in this build');
    return this.o.ai;
  }

  private async settingsCall<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof SettingsError) throw new CoreError(e.code, e.message);
      throw e;
    }
  }

  private projectDirOfGame(game: GameInstall): string {
    return join(this.projectsRoot, slug(game.id));
  }

  private patcherBin(): string {
    return this.o.tools.patcherBin ?? this.o.tools.patcherExe;
  }

  private installKey(root: string): string {
    return process.platform === 'win32' ? root.toLowerCase() : root;
  }

  private async translationStatus(game: GameInstall, verify: boolean) {
    const root = await realpath(game.installDir);
    const projectDir = this.projectDirOfGame(game);
    const projectId = (await this.readManifest(projectDir).catch(() => undefined))?.id;
    const state = await readInstalledTranslations(this.patcherBin(), root, projectId, verify);
    const busy = this.installActions.has(this.installKey(root)) || this.creatingProjects.has(projectDir)
      || [...this.running.values()].some((job) => job.projectDir === projectDir);
    return { ...state, busy };
  }

  private async changeInstalledTranslation(
    game: GameInstall,
    patchId: string,
    operation: (projectDir: string, root: string, bin: string) => Promise<void>,
  ) {
    const projectDir = this.projectDirOfGame(game);
    const root = await realpath(game.installDir);
    const key = this.installKey(root);
    this.assertIdle(projectDir);
    if (this.installActions.has(key)) throw new CoreError('JOB_ALREADY_RUNNING', 'install operation already running');
    const bin = this.patcherBin();
    this.creatingProjects.add(projectDir);
    const pending = withProjectWrite(projectDir, async () => {
      const current = await readInstalledTranslations(bin, root);
      if (current.recoveryRequired) throw new CoreError('PATCH_RECOVERY_REQUIRED', 'interrupted install found');
      if (!current.installed.some((item) => item.patchId === patchId)) {
        throw new CoreError('PATCH_CONFLICT', 'installed translation changed');
      }
      await operation(projectDir, root, bin);
    });
    this.installActions.set(key, pending);
    try {
      await pending;
    } finally {
      this.installActions.delete(key);
      this.creatingProjects.delete(projectDir);
    }
    return this.translationStatus(game, false);
  }

  /** Só leitura: o que a remoção afetaria. Na pasta do jogo, só olha se há recibo do bf-patcher. */
  private async removalInfo(game: GameInstall): Promise<GameRemovalInfo> {
    const projectDir = this.projectDirOfGame(game);
    const manifest = await this.readManifest(projectDir).catch(() => undefined);
    let patchInstalled = false;
    const receipts = join(game.installDir, '.babelforge', 'receipts');
    for (const id of await readdir(receipts).catch(() => [] as string[])) {
      if (await stat(join(receipts, id, 'install-receipt.json')).then((s) => s.isFile(), () => false)) {
        patchInstalled = true;
        break;
      }
    }
    return {
      gameId: game.id,
      title: game.title,
      hasProject: manifest !== undefined || !!this.runtime.projectData?.pending().includes(projectDir),
      ...(manifest ? { projectName: manifest.name, projectId: manifest.id } : {}),
      patchInstalled,
      jobRunning: this.creatingProjects.has(projectDir) || [...this.running.values()].some((j) => j.projectDir === projectDir),
    };
  }

  private async gameById(id: string): Promise<GameInstall> {
    const game = (await this.loadGames()).get(id);
    if (!game) throw new CoreError('GAME_NOT_FOUND', `game not registered: ${id}`);
    return game;
  }

  private requireAvailable(dir: string): string {
    if (this.runtime.projectData?.pending().includes(dir)) throw new CoreError('WORKSPACE_MISSING', 'Complete the interrupted removal in the Library');
    return dir;
  }

  private async projectDirOf(projectId: string): Promise<string> {
    const hit = this.projectDirs.get(projectId);
    if (hit) return this.requireAvailable(hit);
    const names = await readdir(this.projectsRoot).catch(() => [] as string[]);
    for (const name of names) {
      const dir = join(this.projectsRoot, name);
      const m = await this.readManifest(dir).catch(() => undefined);
      if (m) this.projectDirs.set(m.id, dir);
    }
    const found = this.projectDirs.get(projectId);
    if (!found) throw new CoreError('WORKSPACE_MISSING', `project not found: ${projectId}`);
    return this.requireAvailable(found);
  }

  private async readManifest(projectDir: string): Promise<ProjectManifest> {
    const raw = await readJson(join(projectDir, 'babelforge.project.json'));
    if (raw === undefined) throw new CoreError('WORKSPACE_MISSING', 'project manifest not found');
    return ProjectManifestSchema.parse(raw);
  }

  /** Caminho vindo do renderer só vale se estiver dentro de uma pasta escolhida no diálogo nativo (PathGuard). */
  private async assertApproved(path: string): Promise<void> {
    if (!isAbsolute(path)) throw new CoreError('PATH_NOT_APPROVED', 'path must be absolute');
    const target = resolve(path);
    // 1) lexical: só cria algo se já estiver sob uma pasta aprovada; 2) realpath (symlink/junction) via PathGuard.
    const lexical = this.approved.some((root) => {
      const rel = relative(root, target);
      return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
    });
    if (lexical) {
      await mkdir(target, { recursive: true }).catch(() => undefined);
      for (const root of this.approved) {
        if (await PathGuard.isInside(root, target)) return;
      }
    }
    throw new CoreError('PATH_NOT_APPROVED', 'path was not selected through the folder dialog', 'use dialog.pickFolder first');
  }

  // --- segmentos ----------------------------------------------------------

  private async validationContext(projectDir: string): Promise<ValidationContext> {
    const project = await this.readManifest(projectDir);
    const glossary = z.array(GlossaryEntrySchema).safeParse(await readJson(join(projectDir, 'glossary.json')));
    const characters = z.array(CharacterSchema).safeParse(await readJson(join(projectDir, 'characters.json')));
    return this.pipeline.validationContext({
      project, glossary: glossary.success ? glossary.data : [], characters: characters.success ? characters.data : [],
    });
  }

  /** Lê `translations/*.jsonl`; o cache é invalidado por mtime/tamanho dos arquivos. */
  private async segmentIndex(projectDir: string): Promise<SegmentIndex> {
    const dir = join(projectDir, 'translations');
    const names = (await readdir(dir).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err;
      return [] as string[];
    })).filter((n) => n.endsWith('.jsonl')).sort();
    const stats = await Promise.all(names.map((n) => stat(join(dir, n), { bigint: true })));
    const signature = names.map((n, i) => `${n}:${stats[i]?.ctimeNs}:${stats[i]?.size}`).join('|');
    const cached = this.segCache.get(projectDir);
    if (cached?.signature === signature) return cached;
    const segments: Segment[] = [];
    const fileOf = new Map<string, string>();
    for (const n of names) {
      const file = join(dir, n);
      for (const s of await readAllSegments(file)) {
        if (fileOf.has(s.id)) throw new CoreError('VALIDATION_FAILED', 'Duplicate segment ID');
        segments.push(s);
        fileOf.set(s.id, file);
      }
    }
    const index = { signature, segments, fileOf };
    this.segCache.clear();
    this.segCache.set(projectDir, index);
    return index;
  }
}

function toView(s: Segment): SegmentView {
  return {
    id: s.id,
    source: s.source,
    sourceHash: s.sourceHash,
    target: s.target,
    status: s.status,
    file: s.context.file,
    category: segmentCategory(s),
    ...(s.context.scene ? { scene: s.context.scene } : {}),
    ...(s.previousSource ? { previousSource: s.previousSource } : {}),
    ...(s.history?.length ? { history: s.history } : {}),
    ...(s.context.speaker !== undefined ? { speaker: s.context.speaker } : {}),
    ...(s.issues !== undefined && s.issues.length > 0 ? { issues: s.issues } : {}),
  };
}
