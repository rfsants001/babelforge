import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { loadMigrations, openDatabase } from '@babelforge/storage';
import { profileUpgrade, saveRecoveryCopy } from '../src/index.js';

it('keeps a verified, isolated copy before upgrade, including WAL data but excluding secrets and game resources', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bf-migration-'));
  const profile = join(dir, 'old');
  const game = join(profile, 'projects', 'game');
  const tr = join(game, 'translations');
  const file = join(profile, 'babelforge.db');
  try {
    expect(await profileUpgrade(profile)).toBeUndefined();
    await mkdir(tr, { recursive: true });
    await writeFile(join(profile, 'secrets.json'), 'private');
    await writeFile(join(game, 'original.pak'), 'commercial');
    await writeFile(join(game, 'glossary.json'), '[]');
    await writeFile(join(game, 'babelforge.project.json'), '{"id":"example"}');
    await writeFile(join(tr, 'menu.jsonl'), '{"target":"Continuar","status":"reviewed"}\n');
    const db = new DatabaseSync(file);
    let backup: string;
    try {
      db.exec('PRAGMA journal_mode=WAL');
      for (const m of loadMigrations().slice(0, 2)) db.exec(m.sql);
      db.exec("PRAGMA user_version=2; INSERT INTO cache (key,value,created_at) VALUES('old','ok','now')");
      expect(await profileUpgrade(profile)).toMatchObject({ from: 2, to: 3 });
      await expect(saveRecoveryCopy(profile, game)).rejects.toThrow();
      backup = await saveRecoveryCopy(profile, dir);
      expect(db.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 2 });
    } finally { db.close(); }
    const saved = new DatabaseSync(join(backup, 'babelforge.db'), { readOnly: true });
    try {
      expect(saved.prepare('PRAGMA user_version').get()).toMatchObject({ user_version: 2 });
      expect(saved.prepare("SELECT value FROM cache WHERE key='old'").get()).toMatchObject({ value: 'ok' });
    } finally { saved.close(); }
    const copied = join(backup, 'projects', 'game');
    expect(await readFile(join(copied, 'translations', 'menu.jsonl'))).toEqual(await readFile(join(tr, 'menu.jsonl')));
    expect(existsSync(join(copied, 'glossary.json'))).toBe(true);
    expect(existsSync(join(backup, 'secrets.json'))).toBe(false);
    expect(existsSync(join(copied, 'original.pak'))).toBe(false);
    expect(JSON.parse(await readFile(join(backup, 'recovery.json'), 'utf8')).files).toHaveLength(4);
    openDatabase(file).close();
    expect(await profileUpgrade(profile)).toBeUndefined();
  } finally { await rm(dir, { recursive: true, force: true }); }
});
