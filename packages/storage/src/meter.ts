import { randomUUID } from 'node:crypto';
import type { Db } from './database.js';
import { createUsageRepo, type UsageRecord } from './repos.js';

/** The authoritative usage rows are provider-reported only. Estimates are kept separately. */
export function projectMeter(db: Db) {
  const reported = createUsageRepo(db);
  const counters = db.prepare(`SELECT count(*) AS calls, coalesce(sum(input_tokens),0) AS inputTokens,
    coalesce(sum(output_tokens),0) AS outputTokens, sum(cost_usd) AS costUsd, sum(cached_input) AS cachedInputTokens
    FROM usage JOIN jobs ON usage.job_id=jobs.id WHERE project_id=?`);
  const last = db.prepare(`SELECT sum(input_tokens) AS inputTokens, sum(output_tokens) AS outputTokens FROM usage
    WHERE job_id=(SELECT jobs.id FROM jobs JOIN usage ON jobs.id=usage.job_id WHERE project_id=? ORDER BY started_at DESC, jobs.rowid DESC LIMIT 1)
    GROUP BY job_id`);
  const estimated = db.prepare(`SELECT coalesce(sum(estimate),0) AS reserved,
    count(*) AS unmeasured, coalesce(sum(usage_reservations.state='pending'),0) AS uncertain
    FROM usage_reservations JOIN jobs ON job_id=jobs.id WHERE project_id=?`);
  const tasks = db.prepare(`SELECT task, count(*) AS calls, sum(input_tokens) AS inputTokens, sum(output_tokens) AS outputTokens
    FROM usage JOIN jobs ON usage.job_id=jobs.id WHERE project_id=? AND task IS NOT NULL GROUP BY task ORDER BY task`);
  const pending = db.prepare(`SELECT substr(request_id, 1, 8) AS ref, task, estimate FROM usage_reservations
    JOIN jobs ON job_id=jobs.id WHERE project_id=? AND usage_reservations.state='pending' ORDER BY usage_reservations.rowid`);
  const current = db.prepare('SELECT token_limit FROM project_limits WHERE project_id=?').pluck();
  const owner = db.prepare('SELECT project_id FROM jobs WHERE id=?').pluck();
  const hold = db.prepare("INSERT INTO usage_reservations VALUES(?,?,?,'pending',?)");
  const release = db.prepare('DELETE FROM usage_reservations WHERE job_id=? AND request_id=? RETURNING task').pluck();
  const estimate = db.prepare("UPDATE usage_reservations SET state='estimated' WHERE job_id=? AND request_id=?");
  const summary = (project: string) => {
    const totals = counters.get(project) as { calls: number; inputTokens: number; outputTokens: number; costUsd: number | null; cachedInputTokens: number | null };
    const estimates = estimated.get(project) as { reserved: number; uncertain: number; unmeasured: number };
    const limit = (current.get(project) as number | undefined) ?? null;
    const used = totals.inputTokens + totals.outputTokens + estimates.reserved;
    const lastJob = last.get(project) as { inputTokens: number; outputTokens: number } | undefined;
    const breakdown = tasks.all(project) as { task: NonNullable<UsageRecord['task']>; calls: number; inputTokens: number; outputTokens: number }[];
    const unresolved = pending.all(project) as { ref: string; task: NonNullable<UsageRecord['task']>; estimate: number }[];
    return { breakdown, unresolved, ...(lastJob ? { lastJob } : {}), ...totals, ...estimates, limit, remaining: limit === null ? null : Math.max(0, limit - used) };
  };
  const reserve = db.transaction((jobId: string, tokens: number, task: UsageRecord['task'] = 'translate') => {
    const project = owner.get(jobId) as string | undefined;
    if (project && current.get(project) !== undefined && (summary(project).remaining ?? 0) < tokens) return null;
    const id = randomUUID();
    hold.run(jobId, id, tokens, task);
    return id;
  });
  const settle = db.transaction((jobId: string, id: string, row?: UsageRecord | null) => {
    if (row === undefined) { estimate.run(jobId, id); return; }
    const task = release.get(jobId, id) as UsageRecord['task'];
    if (task && row) reported.add({ ...row, jobId, task });
  });
  return {
    ...reported, summary,
    reserve: (jobId: string, tokens: number, task?: UsageRecord['task']) => reserve.immediate(jobId, tokens, task),
    settle: (jobId: string, id: string, row?: UsageRecord | null) => settle(jobId, id, row),
    acknowledge(project: string) {
      db.prepare("UPDATE usage_reservations SET state='estimated' WHERE state='pending' AND job_id IN (SELECT id FROM jobs WHERE project_id=?)").run(project);
    },
    setLimit(project: string, tokens: number | null) {
      if (tokens === null) db.prepare('DELETE FROM project_limits WHERE project_id=?').run(project);
      else db.prepare('INSERT OR REPLACE INTO project_limits VALUES(?,?)').run(project, tokens);
    },
  };
}
