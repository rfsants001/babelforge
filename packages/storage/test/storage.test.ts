import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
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
    expect(db.pragma('user_version', { simple: true })).toBe(2);
  });

  it('is idempotent: running migrations twice and reopening does not fail or reapply', () => {
    const first = track(openDatabase(dbPath));
    first.prepare("INSERT INTO cache (key, value, created_at) VALUES ('k', 'v', 'now')").run();
    expect(migrate(first)).toBe(2);
    first.close();

    const second = track(openDatabase(dbPath));
    expect(migrate(second)).toBe(2);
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

  it('loads migrations from the package folder', () => {
    const migs = loadMigrations();
    expect(migs.map((m) => m.name)).toEqual(['001_init.sql', '002_checkpoint_results.sql']);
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

