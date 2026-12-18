import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// An empty SQLite file supplies a crash-released OS write lock. The lock never
// contains user data and survives a workspace rename during deletion.
export async function acquireProjectLease(dir: string): Promise<() => void> {
  const absolute = await realpath(dir).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') throw err;
    return resolve(dir);
  });
  const key = createHash('sha256').update(process.platform === 'win32' ? absolute.toLowerCase() : absolute).digest('hex');
  const root = join(tmpdir(), 'babelforge-locks-' + (process.getuid?.() ?? 'local'));
  await mkdir(root, { recursive: true, mode: 0o700 });
  const folder = await lstat(root);
  if (folder.isSymbolicLink() || (process.platform !== 'win32' && folder.uid !== (process.getuid?.() ?? 'local'))) {
    throw Object.assign(new Error('Invalid lock directory'), { code: 'EACCES' });
  }
  const db = new Database(join(root, key + '.lock'), { timeout: 0 });
  try {
    db.exec('BEGIN IMMEDIATE');
    return () => db.close();
  } catch (e) {
    db.close();
    throw e;
  }
}
