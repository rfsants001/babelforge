import type { QualityGroup, Segment, ValidationIssue } from '@babelforge/contracts';
import { segmentCategory } from './translation-plan.js';
import { isApplicable } from '@babelforge/workspace';

export function readiness(segments: readonly Segment[], issues: readonly ValidationIssue[]) {
  const invalid = new Set(issues.filter(i => i.severity === 'error').map(i => i.segmentId));
  let total = 0, ready = 0;
  let firstPending: string | undefined;
  for (const s of segments) {
    if (s.status === 'orphaned') continue;
    total++;
    if (isApplicable(s.status) && s.target.trim() && !invalid.has(s.id)) ready++;
    else firstPending ??= s.id;
  }
  return { ready, total, complete: total > 0 && ready === total, ...(firstPending ? { firstPending } : {}) };
}

/** Mechanical reach and linguistic review are independent. Unknown files are not part of the denominator. */
export function qualityGroups(rows: readonly Segment[], issues: readonly ValidationIssue[]): QualityGroup[] {
  const errors = new Set(issues.filter(i => i.severity === 'error').map(i => i.segmentId));
  const suspects = new Set(issues.filter(i => i.rule === 'untranslated-copy').map(i => i.segmentId));
  const groups = new Map<string, QualityGroup>();
  for (const row of rows) {
    if (row.status === 'orphaned') continue;
    const file = row.context.file;
    const category = segmentCategory(row);
    const key = JSON.stringify([file, category]);
    const group = groups.get(key) ?? { file, category, total: 0, pending: 0, possibleCopies: 0, reviewed: 0, errors: 0, approvedCopies: 0 };
    groups.set(key, group);
    group.total++;
    const invalid = errors.has(row.id);
    if (!isApplicable(row.status) || !row.target.trim() || invalid) group.pending++;
    if (invalid) group.errors++;
    if (row.status === 'reviewed' && !invalid) {
      group.reviewed++;
      if (row.target === row.source) group.approvedCopies++;
    } else if (suspects.has(row.id)) group.possibleCopies++;
  }
  return [...groups.values()].sort((a, b) => b.errors - a.errors || b.pending - a.pending || b.possibleCopies - a.possibleCopies);
}
