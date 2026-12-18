import { withProjectWrite } from './lease.js';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { BfError, GameInstall, PipelineEvent, Result } from '@babelforge/contracts';
import { PipelineFailure, toBfError } from './errors.js';
import { DEFAULT_LANGUAGES, inspectGame, registerGame } from './inspect.js';
import { formatJobState, toJobView, type JobStatus } from './job-state.js';
import { layout, loadRequest, saveRequest, writeJson } from './project-files.js';
import { previewTarget, collectArtifacts, STAGE_FALLBACK, STAGE_IMPL, type RunState } from './stages.js';
import { acceptSuggestions, readSuggestions, saveGlossary, suggestGlossary } from './glossary.js';
import { readGlossary } from './project-files.js';
import { planTranslation, readTranslationSource } from './translation-plan.js';
import { withAdapterValidation } from './adapter-validation.js';
import { newUlid } from './ulid.js';
import {
  STAGES,
  type InspectResult,
  type Pipeline,
  type PipelineDeps,
  type PipelineRequest,
  type PipelineResult,
  type RunOptions,
  type StageName,
} from './types.js';

const NEVER = new AbortController().signal;
const fail = (error: BfError): Result<never> => ({ ok: false, error });

/**
 * Orchestrator: inspect -> project -> extract -> translate -> validate -> apply -> build -> patch -> verify -> installer.
 * All state lives on disk (project dir) and in the job store, so any stage can be (re)started on its own.
 */
export function createPipeline(deps: PipelineDeps): Pipeline {
  const now = (): string => (deps.now?.() ?? new Date()).toISOString();
  const jobs = deps.stores.jobs;

  async function execute(req: PipelineRequest, jobId: string, opts: RunOptions, resumed: boolean): Promise<Result<PipelineResult>> {
    let result: Result<PipelineResult>;
    try {
      result = await withProjectWrite(req.projectDir, () => executeLocked(req, jobId, opts, resumed));
    } catch (e) {
      result = fail(toBfError(e, 'WORKSPACE_MISSING'));
    }
    // A listener may immediately start the next job. Release the lease before notifying it.
    try {
      opts.onEvent?.(result.ok ? { type: 'job.finished', jobId, ok: true }
        : { type: 'job.finished', jobId, ok: false, error: result.error });
    } catch { deps.logger.warn('job.finished listener failed', { jobId }); }
    return result;
  }

  async function executeLocked(req: PipelineRequest, jobId: string, opts: RunOptions, resumed: boolean): Promise<Result<PipelineResult>> {
    const signal = opts.signal ?? NEVER;
    const projectDir = resolve(req.projectDir);
    const from = req.from ?? 'inspect';
    const to = req.to ?? 'installer';
    const fromIdx = STAGES.indexOf(from);
    const toIdx = STAGES.indexOf(to);
    if (fromIdx > toIdx) return fail({ code: 'WORKSPACE_MISSING', message: `from (${from}) vem depois de to (${to})` });
    const range = STAGES.slice(fromIdx, toIdx + 1);

    const emit = (e: PipelineEvent): void => {
      if (e.type === 'batch.done' && firstBatchMs === undefined) firstBatchMs = Date.now() - startedAt;
      try {
        opts.onEvent?.(e);
      } catch (err) {
        deps.logger.warn('listener de evento falhou', { error: String(err) });
      }
    };
    const setState = (status: JobStatus, stage: StageName, progress: number, error?: BfError): void => {
      jobs.updateState(jobId, formatJobState(status, stage), {
        progress,
        ...(status !== 'running' ? { finishedAt: now() } : {}),
        ...(error ? { error: JSON.stringify(error) } : {}),
      });
    };

    const state: RunState = { result: {} };
    const done: StageName[] = [];
    const startedAt = Date.now();
    const timings: { stage: StageName; durationMs: number; status: 'completed' | 'failed' }[] = [];
    let firstBatchMs: number | undefined;
    let current: StageName = from;
    let latestProgress = 0;
    const finish = async (error?: BfError): Promise<Result<PipelineResult>> => {
      await writeJson(join(layout(projectDir).requests, jobId + '.metrics.json'), {
        version: 1, durationMs: Date.now() - startedAt, firstBatchMs, timings,
        translation: state.result.translation, ...(error ? { errorCode: error.code } : {}),
      }).catch(() => undefined);
      if (error) {
        const status: JobStatus = error.code === 'CANCELLED' ? 'cancelled' : 'failed';
        setState(status, current, latestProgress, error);
        return fail(error);
      }
      setState('completed', current, 1);
      return { ok: true, value: { jobId, projectDir, stages: done, artifacts: await collectArtifacts(projectDir), ...state.result } };
    };

    try {
      await mkdir(projectDir, { recursive: true });
      const { from: _from, jobId: _jobId, ...persisted } = req;
      void _from;
      void _jobId;
      await saveRequest(projectDir, jobId, { ...persisted, projectDir, to });
      if (jobs.get(jobId)) jobs.updateState(jobId, formatJobState('running', from), { progress: 0 });
      else jobs.create({ id: jobId, projectId: projectDir, kind: 'pipeline', state: formatJobState('running', from), startedAt: now() });
    } catch (e) {
      return fail(toBfError(e, 'WORKSPACE_MISSING'));
    }
    emit({ type: 'job.started', jobId, kind: resumed ? 'pipeline.resume' : 'pipeline' });

    for (const stage of range) {
      current = stage;
      const idx = range.indexOf(stage);
      if (signal.aborted) return finish({ code: 'CANCELLED', message: `cancelado antes do estágio ${stage}` });
      const started = Date.now();
      latestProgress = idx / range.length;
      setState('running', stage, latestProgress);
      emit({ type: 'stage.start', jobId, stage });
      try {
        await STAGE_IMPL[stage]({
          deps,
          req: { ...req, projectDir },
          jobId,
          projectDir,
          signal,
          emit,
          progress: (fraction) => {
            const overall = (idx + Math.min(1, Math.max(0, fraction))) / range.length;
            latestProgress = Math.max(latestProgress, overall);
            emit({ type: 'job.progress', jobId, progress: overall });
          },
          state,
        });
      } catch (e) {
        const error = signal.aborted && !(e instanceof PipelineFailure) ? { code: 'CANCELLED' as const, message: 'cancelado' } : toBfError(e, STAGE_FALLBACK[stage]);
        timings.push({ stage, durationMs: Date.now() - started, status: 'failed' });
        deps.logger.error('estágio falhou', { stage, code: error.code, message: error.message });
        emit({ type: 'stage.error', jobId, stage, error });
        return finish(error);
      }
      done.push(stage);
      const durationMs = Date.now() - started;
      timings.push({ stage, durationMs, status: 'completed' });
      emit({ type: 'stage.done', jobId, stage, durationMs });
      emit({ type: 'job.progress', jobId, progress: (idx + 1) / range.length });
    }
    return finish();
  }

  return {
    async previewTarget(projectDir, id, hash, signal) {
      try {
        const jobId = (deps.newId ?? newUlid)();
        const target = await withProjectWrite(projectDir, () => previewTarget(deps, projectDir, id, hash, jobId, signal));
        return { ok: true, value: target };
      } catch (error) { return fail(toBfError(error, 'PROVIDER_UNAVAILABLE')); }
    },
    async previewSegments(projectDir) {
      try {
        const { merged } = await readTranslationSource(deps, projectDir);
        return { ok: true, value: merged };
      } catch (error) {
        return fail(toBfError(error, 'WORKSPACE_MISSING'));
      }
    },
    async plan(projectDir, scope, refresh) {
      try {
        const run = () => planTranslation(deps, projectDir, scope, refresh);
        return { ok: true, value: await (refresh ? withProjectWrite(projectDir, run) : run()) };
      } catch (e) {
        return fail(toBfError(e, 'WORKSPACE_MISSING'));
      }
    },
    validationContext: (context) => withAdapterValidation(context, deps.adapters.get(context.project.adapterId)),

    run: (req, opts = {}) => execute(req, req.jobId ?? (deps.newId ?? newUlid)(), opts, req.jobId !== undefined && jobs.get(req.jobId) !== undefined),

    async resume(jobId, opts = {}) {
      const row = jobs.get(jobId);
      const job = row ? toJobView(row) : undefined;
      if (!job) return fail({ code: 'WORKSPACE_MISSING', message: `job não encontrado: ${jobId}` });
      const saved = await loadRequest(job.projectDir, jobId).catch(() => undefined);
      if (!saved) return fail({ code: 'WORKSPACE_MISSING', message: `requisição do job ${jobId} não encontrada em ${job.projectDir}` });
      if (job.status === 'completed') {
        return { ok: true, value: { jobId, projectDir: job.projectDir, stages: [], artifacts: await collectArtifacts(job.projectDir) } };
      }
      // The stage that failed/was cancelled did not complete: restart exactly there.
      return execute({ ...saved, from: job.stage, jobId }, jobId, opts, true);
    },

    async scan(path, signal) {
      try {
        if (path !== undefined) return { ok: true, value: [await registerGame(resolve(path))] };
        const found: GameInstall[] = [];
        for (const s of deps.scanners ?? []) {
          if (await s.isAvailable()) found.push(...(await s.scan(signal)));
        }
        return { ok: true, value: found };
      } catch (e) {
        return fail(toBfError(e, 'GAME_NOT_FOUND'));
      }
    },

    async inspect(gamePath, signal, targetLang): Promise<Result<InspectResult>> {
      try {
        const { adapter: _adapter, ...r } = await inspectGame(deps, resolve(gamePath), signal ?? NEVER, {
          projectId: newUlid(),
          workDir: tmpdir(),
          reportUnsupported: true,
          ...(targetLang ? { languages: { ...DEFAULT_LANGUAGES, target: targetLang } } : {}),
        });
        void _adapter;
        return { ok: true, value: r };
      } catch (e) {
        return fail(toBfError(e, 'GAME_NOT_FOUND'));
      }
    },

    glossary: {
      async list(projectDir) {
        try {
          const dir = resolve(projectDir);
          const sug = await readSuggestions(dir);
          return { ok: true, value: { glossary: await readGlossary(dir), suggestions: sug?.items ?? [], ...(sug ? { suggestedBy: sug.provider } : {}) } };
        } catch (e) {
          return fail(toBfError(e, 'WORKSPACE_MISSING'));
        }
      },
      async suggest(projectDir, providerId, signal) {
        try {
          return { ok: true, value: await withProjectWrite(projectDir, () => suggestGlossary(deps, resolve(projectDir), providerId, signal ?? NEVER, now())) };
        } catch (e) {
          return fail(toBfError(e, 'PROVIDER_UNAVAILABLE'));
        }
      },
      async accept(projectDir, terms) {
        try {
          return { ok: true, value: await withProjectWrite(projectDir, () => acceptSuggestions(resolve(projectDir), terms)) };
        } catch (e) {
          return fail(toBfError(e, 'WORKSPACE_MISSING'));
        }
      },
      async save(projectDir, entries) {
        try {
          return { ok: true, value: await withProjectWrite(projectDir, () => saveGlossary(resolve(projectDir), entries)) };
        } catch (e) {
          return fail(toBfError(e, 'VALIDATION_FAILED'));
        }
      },
    },

    jobs: {
      get: (id) => {
        const row = jobs.get(id);
        return row ? toJobView(row) : undefined;
      },
      list: (projectDir) =>
        jobs
          .list(projectDir === undefined ? undefined : resolve(projectDir))
          .map((r) => toJobView(r))
          .filter((j): j is NonNullable<typeof j> => j !== undefined),
    },
  };
}
