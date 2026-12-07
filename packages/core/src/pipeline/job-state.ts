import type { BfError } from '@babelforge/contracts';
import type { JobRow } from './stores.js';
import { STAGES, type StageName } from './types.js';

export type JobStatus = 'running' | 'completed' | 'failed' | 'cancelled';

/** The `jobs.state` column holds `<status>@<stage>` (no schema change): stage = the one running/failed/last done. */
export function formatJobState(status: JobStatus, stage: StageName): string {
  return `${status}@${stage}`;
}

export interface JobView {
  id: string;
  /** Project directory (stored in `jobs.project_id`). */
  projectDir: string;
  kind: string;
  status: JobStatus;
  /** Running/failed/cancelled: the stage to resume from. Completed: the last stage run. */
  stage: StageName;
  progress: number;
  startedAt: string;
  finishedAt: string | null;
  error: BfError | null;
}

export function toJobView(row: JobRow): JobView | undefined {
  const [status, stage] = row.state.split('@');
  if (!['running', 'completed', 'failed', 'cancelled'].includes(status ?? '')) return undefined;
  if (!(STAGES as readonly string[]).includes(stage ?? '')) return undefined;
  let error: BfError | null = null;
  if (row.error) {
    try {
      error = JSON.parse(row.error) as BfError;
    } catch {
      error = { code: 'BUILD_FAILED', message: row.error };
    }
  }
  return {
    id: row.id,
    projectDir: row.projectId,
    kind: row.kind,
    status: status as JobStatus,
    stage: stage as StageName,
    progress: row.progress,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    error,
  };
}
