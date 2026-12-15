import type { JobView } from '../core/workbench.service';

/** Keep the visible label, meter and accessible value in sync. */
export function jobPercent(job: Pick<JobView, 'coverage' | 'progress'> | null): number {
  if (!job) return 0;
  const { coverage, progress } = job;
  if (coverage?.total) {
    return Math.min(100, Math.max(0, Math.floor(coverage.ready * 100 / coverage.total)));
  }
  return progress >= 1 ? 100 : Math.min(99, Math.max(0, Math.round(progress * 100)));
}
