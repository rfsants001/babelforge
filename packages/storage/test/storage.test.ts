import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  acquireProjectLease, ownedCache, projectData, projectMeter,
  createCacheRepo,
  createCheckpointsRepo,
  createJobsRepo,
  createUsageRepo,
  loadMigrations,
  migrate,
  openDatabase,
  type Db,
} from '../src/index.js';

let dir: string;
let dbPath: string;
const open: Db[] = [];

function track(db: Db): Db {
  open.push(db);
  return db;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'bf-storage-'));
  dbPath = path.join(dir, 'babelforge.db');
});

afterEach(async () => {
  for (const db of open.splice(0)) if (db.open) db.close();
  await rm(dir, { recursive: true, force: true });
});

function tableNames(db: Db): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table') AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
}

describe('openDatabase and migrations', () => {
  it('enables WAL and foreign keys and creates the SPEC §13 tables', () => {
    const db = track(openDatabase(dbPath));

    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(tableNames(db)).toEqual(
      expect.arrayContaining(['games', 'projects', 'jobs', 'checkpoints', 'tm_entries', 'cache', 'usage', 'tm_fts']),
    );
    expect(db.pragma('user_version', { simple: true })).toBe(3);
  });

  it('is idempotent: running migrations twice and reopening does not fail or reapply', () => {
    const first = track(openDatabase(dbPath));
    first.prepare("INSERT INTO cache (key, value, created_at) VALUES ('k', 'v', 'now')").run();
    expect(migrate(first)).toBe(3);
    first.close();

    const second = track(openDatabase(dbPath));
    expect(migrate(second)).toBe(3);
    const row = second.prepare("SELECT value FROM cache WHERE key = 'k'").get() as { value: string };
    expect(row.value).toBe('v');
  });

  it('applies only pending migrations, in version order, and records user_version', () => {
    const db = track(new Database(":memory:"));
    const migs = [
      { version: 2, name: '002_b.sql', sql: 'CREATE TABLE b (x INTEGER);' },
      { version: 1, name: '001_a.sql', sql: 'CREATE TABLE a (x INTEGER);' },
    ];
    expect(migrate(db, migs)).toBe(2);
    expect(tableNames(db)).toEqual(['a', 'b']);
    expect(migrate(db, [...migs, { version: 3, name: '003_c.sql', sql: 'CREATE TABLE c (x INTEGER);' }])).toBe(3);
    expect(tableNames(db)).toEqual(['a', 'b', 'c']);
  });

  it('rolls back a failing migration and leaves user_version untouched', () => {
    const db = track(new Database(":memory:"));
    const bad = [{ version: 1, name: '001_bad.sql', sql: 'CREATE TABLE ok (x INTEGER); CREATE TABLE ok (x INTEGER);' }];
    expect(() => migrate(db, bad)).toThrow();
    expect(db.pragma('user_version', { simple: true })).toBe(0);
    expect(tableNames(db)).toEqual([]);
  });

  it('never opens newer profiles for writing', () => {
    const db = track(new Database(dbPath));
    db.pragma('user_version = 99');
    db.close();
    expect(() => openDatabase(dbPath)).toThrow(/newer/);
    const saved = track(new Database(dbPath, { readonly: true }));
    expect(saved.pragma('user_version', { simple: true })).toBe(99);
  });

  it('loads migrations from the package folder', () => {
    const migs = loadMigrations();
    expect(migs.map((m) => m.name)).toEqual(['001_init.sql', '002_checkpoint_results.sql', '003_project_lifecycle.sql']);
    expect(migs[0]?.sql).toContain('CREATE VIRTUAL TABLE tm_fts');
  });

  it('rejects two migration files with the same version', async () => {
    const migDir = path.join(dir, 'migs');
    await mkdir(migDir);
    await writeFile(path.join(migDir, '001_a.sql'), 'SELECT 1;');
    await writeFile(path.join(migDir, '001_b.sql'), 'SELECT 1;');
    expect(() => loadMigrations(migDir)).toThrow(/duplicada/);
  });

  it('keeps the FTS index in sync with tm_entries', () => {
    const db = track(openDatabase(dbPath));
    db.prepare(
      "INSERT INTO tm_entries (id, source_lang, target_lang, source_hash, source, target, provider, quality, created_at) VALUES (1, 'en', 'pt-BR', 'h', 'Open the door', 'Abra a porta', 'mock', 'ok', 'now')",
    ).run();
    const hit = db.prepare("SELECT rowid FROM tm_fts WHERE tm_fts MATCH 'door'").all();
    expect(hit).toEqual([{ rowid: 1 }]);
    db.prepare('DELETE FROM tm_entries WHERE id = 1').run();
    expect(db.prepare("SELECT rowid FROM tm_fts WHERE tm_fts MATCH 'door'").all()).toEqual([]);
  });
});

describe('repositories', () => {
  it('jobs: create, update state and read back', () => {
    const db = track(openDatabase(dbPath));
    const jobs = createJobsRepo(db);
    jobs.create({ id: 'j1', projectId: 'p1', kind: 'translate', state: 'queued', startedAt: '2026-12-06T10:00:00.000Z' });

    expect(jobs.get('j1')).toEqual({
      id: 'j1',
      projectId: 'p1',
      kind: 'translate',
      state: 'queued',
      progress: 0,
      startedAt: '2026-12-06T10:00:00.000Z',
      finishedAt: null,
      error: null,
    });

    jobs.updateState('j1', 'failed', { progress: 0.5, finishedAt: '2026-12-06T10:05:00.000Z', error: 'PROVIDER_UNAVAILABLE' });
    expect(jobs.get('j1')).toMatchObject({ state: 'failed', progress: 0.5, error: 'PROVIDER_UNAVAILABLE' });
    expect(jobs.get('missing')).toBeUndefined();
    expect(() => jobs.updateState('missing', 'running')).toThrow(/não encontrado/);
  });

  it('checkpoints: upsert replaces the same batch and lists by job', () => {
    const db = track(openDatabase(dbPath));
    const cps = createCheckpointsRepo(db);
    cps.upsert({ jobId: 'j1', batchId: 'b2', state: 'pending', attempts: 0, usage: null });
    cps.upsert({ jobId: 'j1', batchId: 'b1', state: 'done', attempts: 1, usage: { inputTokens: 10, outputTokens: 4 } });
    cps.upsert({ jobId: 'j1', batchId: 'b2', state: 'done', attempts: 2, usage: { inputTokens: 3, outputTokens: 1, costUsd: 0.01 } });
    cps.upsert({ jobId: 'j2', batchId: 'b1', state: 'pending', attempts: 0, usage: null });

    expect(cps.listByJob('j1')).toEqual([
      { jobId: 'j1', batchId: 'b1', state: 'done', attempts: 1, usage: { inputTokens: 10, outputTokens: 4 } },
      { jobId: 'j1', batchId: 'b2', state: 'done', attempts: 2, usage: { inputTokens: 3, outputTokens: 1, costUsd: 0.01 } },
    ]);
    expect(cps.listByJob('nope')).toEqual([]);
  });

  it('cache: get returns undefined for misses, set overwrites', () => {
    const db = track(openDatabase(dbPath));
    const cache = createCacheRepo(db, () => '2026-12-06T00:00:00.000Z');
    expect(cache.get('abc')).toBeUndefined();
    cache.set('abc', '{"items":[]}');
    cache.set('abc', '{"items":[1]}');
    expect(cache.get('abc')).toBe('{"items":[1]}');
  });

  it('usage: add rows and sum them per job', () => {
    const db = track(openDatabase(dbPath));
    const usage = createUsageRepo(db);
    expect(usage.sumByJob('j1')).toEqual({ inputTokens: 0, outputTokens: 0, costUsd: 0 });

    const base = { jobId: 'j1', provider: 'mock', model: 'm', at: '2026-12-06T00:00:00.000Z' };
    usage.add({ ...base, inputTokens: 100, outputTokens: 20, costUsd: 0.5 });
    usage.add({ ...base, inputTokens: 50, outputTokens: 5 });
    usage.add({ ...base, jobId: 'j2', inputTokens: 999, outputTokens: 999 });

    expect(usage.sumByJob('j1')).toEqual({ inputTokens: 150, outputTokens: 25, costUsd: 0.5 });
  });
});


describe('durable project state', () => {
  function job(db: Db, id: string, projectId: string) {
    createJobsRepo(db).create({ id, projectId, kind: 'translate', state: 'running', startedAt: new Date().toISOString() });
  }

  it('reserves across writers, settles once, and retains the remaining allowance on restart', () => {
    const db = track(openDatabase(dbPath));
    job(db, 'j1', 'proj');
    job(db, 'j2', 'proj');
    const meter = projectMeter(db);
    meter.setLimit('proj', 45);
    const request = meter.reserve('j1', 26)!;
    const other = track(openDatabase(dbPath));
    expect(projectMeter(other).reserve('j2', 26)).toBeNull();
    const row = { jobId: 'j1', provider: 'mock', model: 'm', at: new Date().toISOString(), inputTokens: 20, outputTokens: 10, cachedInputTokens: 7 };
    meter.settle('j1', request, row);
    meter.settle('j1', request, row);
    other.close();
    db.close();
    const resumed = projectMeter(track(openDatabase(dbPath)));
    expect(resumed.summary('proj')).toMatchObject({ remaining: 15, calls: 1, inputTokens: 20, outputTokens: 10, reserved: 0, cachedInputTokens: 7, breakdown: [{ task: 'translate', calls: 1 }] });
    expect(resumed.reserve('j2', 26)).toBeNull();
    resumed.setLimit('proj', 80);
    const hold = resumed.reserve('j2', 26)!;
    resumed.settle('j2', hold);
    expect(resumed.summary('proj')).toMatchObject({ remaining: 24, unmeasured: 1, uncertain: 0, calls: 1 });
    expect(resumed.reserve('j2', 20)).toBeTruthy();
    expect(resumed.summary('proj').uncertain).toBe(1);
    resumed.acknowledge('proj');
    expect(resumed.summary('proj')).toMatchObject({ remaining: 4, unmeasured: 2, uncertain: 0 });
  });

  it('preserves a v2 snapshot, shared phrases and unclaimed legacy entries until explicit cleanup', () => {
    const old = track(new Database(dbPath));
    migrate(old, loadMigrations().slice(0, 2));
    job(old, 'old', 'a');
    createCacheRepo(old).set('legacy', 'preserve');
    old.exec("INSERT INTO checkpoints (job_id, batch_id, state, attempts) VALUES ('old','b','done',1)");
    const snapshot = path.join(dir, 'baseline.db');
    old.prepare('VACUUM INTO ?').run(snapshot);
    old.close();
    const db = track(openDatabase(dbPath));
    expect(createCheckpointsRepo(db).listByJob('old')).toHaveLength(1);
    job(db, 'new', 'b');
    const cache = ownedCache(db);
    cache.set('both', 'shared', 'old');
    cache.set('a', 'exclusive', 'old');
    expect(cache.get('both', 'new')).toBe('shared');
    projectData(db).erase('a', false);
    db.close();
    const reopened = track(openDatabase(dbPath));
    const data = projectData(reopened);
    expect(data.pending()).toEqual(['a']);
    data.finish('a');
    const next = ownedCache(reopened);
    expect(next.get('a')).toBeUndefined();
    expect(next.get('legacy')).toBe('preserve');
    expect(next.get('both', 'new')).toBe('shared');
    data.erase('b', true);
    expect(next.get('both')).toBeUndefined();
    expect(next.get('legacy')).toBeUndefined();
    const restored = track(new Database(snapshot, { readonly: true }));
    expect(restored.pragma('user_version', { simple: true })).toBe(2);
    expect(restored.prepare('SELECT job_id, batch_id FROM checkpoints').get()).toEqual({ job_id: 'old', batch_id: 'b' });
  });

  it('excludes a second process and recovers the lease when the writer stops abruptly', async () => {
    const module = new URL('../dist/lease.js', import.meta.url);
    // CI builds the workspace before running this integration test.
    const tryWrite = () => spawnSync(process.execPath, ['--input-type=module', '-e', `
      const { acquireProjectLease } = await import(process.argv[1]);
      try { await acquireProjectLease(process.argv[2]); }
      catch (e) { if (e.code === 'SQLITE_BUSY') process.exit(9); throw e; }
      process.exit(0);
    `, module.href, dir], { timeout: 5000, encoding: 'utf8' });
    const release = await acquireProjectLease(dir);
    try {
      const busy = tryWrite();
      expect(busy.status, busy.stderr).toBe(9);
    } finally { release(); }
    const available = tryWrite();
    expect(available.status, available.stderr).toBe(0);
    (await acquireProjectLease(dir))();
  }, 15000);

  it('allows exactly one writing connection per workspace', async () => {
    const release = await acquireProjectLease(dir);
    try { await expect(acquireProjectLease(path.join(dir, '.'))).rejects.toMatchObject({ code: 'SQLITE_BUSY' }); }
    finally { release(); }
    (await acquireProjectLease(dir))();
  });
});
