import { expect, it } from 'vitest';
import type { Segment, ValidationIssue } from '@babelforge/contracts';
import { ensureCapacity, qualityGroups, readiness, toBfError } from '../src/index.js';
import { checkProtection } from '../src/pipeline/protection.js';

it('checks writable capacity per volume with headroom before processing', async () => {
  const inspect = async (s: string) => ({ volume: s === 'out' ? 2n : 1n, free: 6_000_000n });
  const project = { dir: 'profile', bytes: 1_000_000 };
  await expect(ensureCapacity([project, { ...project, dir: 'out' }], inspect)).resolves.toBeUndefined();
  await expect(ensureCapacity([project, { ...project, dir: 'temp' }], inspect))
    .rejects.toMatchObject({ error: { code: 'STORAGE_FULL' } });
  await expect(ensureCapacity([{ dir: '.', bytes: 0 }])).resolves.toBeUndefined();
});

it.each([
  ['ENOSPC', 'STORAGE_FULL'], ['SQLITE_FULL', 'STORAGE_FULL'], ['EROFS', 'STORAGE_DENIED'],
  ['EPERM', 'STORAGE_DENIED'], ['EBUSY', 'STORAGE_BUSY'], ['SQLITE_BUSY', 'STORAGE_BUSY'],
])('separates %s from a provider outage', (code, expected) => {
  expect(toBfError(Object.assign(new Error(), { code }), 'PROVIDER_UNAVAILABLE').code).toBe(expected);
});

it('only permits complete, current and non-empty translations', () => {
  const rows = ['a', 'b', 'c'].map(id => ({ id, status: 'untranslated', target: '' } as Segment));
  expect(readiness([], []).complete).toBe(false);
  expect(readiness(rows, [])).toMatchObject({ ready: 0, total: 3, firstPending: 'a', complete: false });
  rows[0]!.target = 'Start';
  rows[0]!.status = 'reviewed';
  expect(readiness(rows, [])).toMatchObject({ ready: 1, total: 3, firstPending: 'b', complete: false });
  rows[1]!.target = 'Menu';
  rows[1]!.status = 'translated';
  rows[2]!.target = '  ';
  rows[2]!.status = 'translated';
  expect(readiness(rows, []).complete).toBe(false);
  rows[2]!.target = 'Sair';
  expect(readiness(rows, []).complete).toBe(true);
  expect(readiness(rows, [{ segmentId: 'b', severity: 'error' } as ValidationIssue]).complete).toBe(false);
  for (const status of ['draft', 'stale', 'blocked', 'orphaned'] as const) {
    rows[2]!.status = status;
    expect(readiness(rows, []).complete).toBe(status === 'orphaned');
  }
});

it('refuses all explicit protections and unresolved blocking inspections', () => {
  const base = { verdict: 'warn' as const, anticheat: [], signed: [], encrypted: [] };
  expect(() => checkProtection(base)).not.toThrow();
  for (const field of ['anticheat', 'signed', 'encrypted']) {
    expect(() => checkProtection({ ...base, [field]: ['asset'] })).toThrow();
  }
  expect(() => checkProtection({ ...base, verdict: 'blocked' })).toThrow();
});

it('groups possible copies by resource without reopening approved names', () => {
  const rows = ['menu', 'dialogue', 'description', 'other', 'other'].map((category, i) => ({
    id: String(i), context: { category, file: i >= 2 ? 'DLC.int' : 'Base.int' }, source: 'Name', target: 'Name',
    status: i === 3 ? 'reviewed' : i === 4 ? 'orphaned' : 'translated',
  } as Segment));
  const warnings = rows.map(s => ({ severity: 'warning', segmentId: s.id, rule: 'untranslated-copy' } as ValidationIssue));
  const groups = qualityGroups(rows, warnings);
  expect(groups).toHaveLength(4);
  expect(groups.find(g => g.category === 'other')).toMatchObject({ total: 1, reviewed: 1, approvedCopies: 1, possibleCopies: 0 });
  expect(groups.find(g => g.category === 'description')).toMatchObject({ file: 'DLC.int', possibleCopies: 1 });
});
