import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

export type Db = Database.Database;

/** Migrações ficam em `<pacote>/migrations`, um nível acima de `src/` e de `dist/`. */
const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));
const MIGRATION_FILE = /^(\d{3})_[a-z0-9_-]+\.sql$/;

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export function loadMigrations(dir: string = MIGRATIONS_DIR): Migration[] {
  const migrations = readdirSync(dir)
    .map((name): Migration | null => {
      const match = MIGRATION_FILE.exec(name);
      if (!match) return null;
      return { version: Number(match[1]), name, sql: readFileSync(path.join(dir, name), 'utf8') };
    })
    .filter((m): m is Migration => m !== null)
    .sort((a, b) => a.version - b.version);

  const seen = new Set<number>();
  for (const m of migrations) {
    if (seen.has(m.version)) throw new Error(`migração duplicada: ${m.version}`);
    seen.add(m.version);
  }
  return migrations;
}

/**
 * Aplica migrações pendentes segundo `PRAGMA user_version`. Cada migração roda
 * numa transação junto com a atualização da versão. Rodar de novo não faz nada.
 */
export function migrate(db: Db, migrations: Migration[] = loadMigrations()): number {
  const current = db.pragma('user_version', { simple: true }) as number;
  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  if (!ordered.some(m => m.version > current)) return current;
  // Hold the writer lock while re-reading the version. Two starting processes
  // must never apply the same migration or expose an intermediate schema.
  return db.transaction(() => {
    const initial = db.pragma('user_version', { simple: true }) as number;
    if (initial && db.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('Database integrity check failed');
    for (const m of ordered) {
      if (m.version <= initial) continue;
      db.exec(m.sql);
      // PRAGMA não aceita parâmetros vinculados; `version` é um inteiro validado.
      db.pragma(`user_version = ${m.version}`);
    }
    if ((db.pragma('foreign_key_check') as unknown[]).length > 0 || db.pragma('quick_check', { simple: true }) !== 'ok') {
      throw new Error('Database migration validation failed');
    }
    return db.pragma('user_version', { simple: true }) as number;
  }).immediate();
}

function schemaVersion(db: Db) {
  const from = db.pragma('user_version', { simple: true }) as number;
  const to = loadMigrations().at(-1)?.version ?? 0;
  if (from > to) throw new Error('Profile created by a newer Babelforge version');
  return { from, to };
}

export function pendingUpgrade(path: string) {
  const db = new Database(path, { fileMustExist: true, readonly: true });
  try {
    const { from, to } = schemaVersion(db);
    if (from && from < to) {
      if (db.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('Invalid profile database');
      const pages = db.pragma('page_count', { simple: true }) as number;
      const size = db.pragma('page_size', { simple: true }) as number;
      return { from, to, bytes: pages * size };
    }
    return undefined;
  } finally { db.close(); }
}

/** VACUUM INTO includes committed WAL pages. Copying the .db file alone would miss them. */
export function snapshotDatabase(path: string, destination: string) {
  const db = new Database(path, { fileMustExist: true, readonly: true });
  try {
    const { from } = schemaVersion(db);
    db.prepare('VACUUM INTO ?').run(destination);
    const snapshot = new Database(destination, { fileMustExist: true, readonly: true });
    try {
      if (schemaVersion(snapshot).from !== from || snapshot.pragma('integrity_check', { simple: true }) !== 'ok' ||
          (snapshot.pragma('foreign_key_check') as unknown[]).length) throw new Error('Invalid recovery database');
    } finally { snapshot.close(); }
  } finally { db.close(); }
}

/** Abre (ou cria) o banco com WAL, foreign_keys ligado e migrações aplicadas. */
export function openDatabase(path: string): Db {
  const db = new Database(path);
  try {
    schemaVersion(db);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    migrate(db);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}
