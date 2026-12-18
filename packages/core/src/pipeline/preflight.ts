import { tmpdir } from 'node:os';
import type { Result, Segment, TranslationProvider, Usage } from '@babelforge/contracts';
import { failure } from './errors.js';
import { InspectFileSchema, layout, readRequired } from './project-files.js';
import { checkInstallation, checkProtection } from './protection.js';
import { ensureCapacity } from './space.js';
import type { PipelineDeps } from './types.js';

interface Project { deps: PipelineDeps; projectDir: string }

export async function assertProtection(env: Pick<Project, 'projectDir'>): Promise<void> {
  const inspection = await readRequired(layout(env.projectDir).inspect, InspectFileSchema, 'inspection');
  checkProtection(inspection.report.protection);
  const blocker = inspection.report.blockers[0];
  if (blocker) throw failure(blocker.code, blocker.message);
  await checkInstallation(inspection.game);
}

export async function preflightProvider(env: Project, rows: readonly Segment[]) {
  if (env.deps.stores.translation.usage.summary?.(env.projectDir).uncertain) {
    throw failure('USAGE_UNCERTAIN', 'An earlier request may have consumed tokens. Review before retrying.');
  }
  await assertProtection(env);
  const bytes = rows.reduce((n, row) => n + 640 + Buffer.byteLength(row.source) * 3 + Buffer.byteLength(row.target), 0);
  await ensureCapacity([{ dir: env.projectDir, bytes: bytes * 2 }, { dir: tmpdir(), bytes: 0 }]);
}

export async function meteredTask<T extends { usage?: Usage | undefined; model: string }>(
  deps: PipelineDeps, jobId: string, task: 'review' | 'glossary', provider: TranslationProvider,
  estimate: number, send: () => Promise<Result<T>>,
): Promise<Result<T>> {
  const store = deps.stores.translation.usage;
  const reservation = store.reserve?.(jobId, estimate, task);
  if (reservation === null) throw failure('BUDGET_EXCEEDED', 'Project budget exhausted');
  const res = await send();
  if (!res.ok && reservation && provider.info.kind !== 'mock' &&
      ['PROVIDER_TIMEOUT', 'PROVIDER_UNAVAILABLE', 'CANCELLED'].includes(res.error.code)) {
    if (res.error.code === 'CANCELLED') return res;
    throw failure('USAGE_UNCERTAIN', 'No provider receipt. Confirm before retrying.');
  }
  const row = res.ok && res.value.usage ? {
    ...res.value.usage, task, provider: provider.info.id, model: res.value.model, jobId,
    at: (deps.now?.() ?? new Date()).toISOString(),
  } : undefined;
  const refused = !res.ok && ['PROVIDER_LOGIN_REQUIRED', 'PROVIDER_MODEL_MISSING', 'PROVIDER_RATE_LIMIT'].includes(res.error.code);
  if (reservation && store.settle) store.settle(jobId, reservation, refused ? null : row);
  else if (row) store.add(row);
  return res;
}
