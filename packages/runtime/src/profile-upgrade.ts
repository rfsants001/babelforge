import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { ensureCapacity, withProjectWrite } from '@babelforge/core';
import { acquireProjectLease, pendingUpgrade, snapshotDatabase } from '@babelforge/storage';

function absent(err: unknown) {
  if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  return undefined;
}

export async function profileUpgrade(profile: string) {
  const db = join(profile, 'babelforge.db');
  const file = await lstat(db).catch(absent);
  if (!file) return undefined;
  if (!file.isFile()) throw new Error('Invalid profile database');
  const plan = pendingUpgrade(db);
  if (plan) await ensureCapacity([{ dir: profile, bytes: plan.bytes }]);
  return plan;
}

async function digest(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// The copy is explicitly selected by the user, never discovered or restored on startup.
export async function saveRecoveryCopy(profile: string, destination: string) {
  const root = await realpath(profile);
  const parent = await realpath(destination);
  const rel = relative(root, parent);
  if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)) throw new Error('Choose a folder outside the profile');
  return withProjectWrite(root, async () => {
    const plan = await profileUpgrade(root);
    if (!plan) throw new Error('Profile already upgraded');
    const id = 'Babelforge-v' + plan.from + '-' + randomUUID();
    const staging = join(parent, '.' + id + '.partial');
    const release: (() => void)[] = [];
    const paths: string[] = [];
    let bytes = plan.bytes;
    async function include(name: string) {
      const file = await lstat(join(root, name)).catch(absent);
      if (!file) return;
      if (!file.isFile()) throw new Error('Invalid recovery file');
      paths.push(name);
      bytes += file.size;
    }
    async function list(name: string) {
      const path = join(root, name);
      const dir = await lstat(path).catch(absent);
      if (!dir) return [];
      if (!dir.isDirectory()) throw new Error('Invalid recovery directory');
      return readdir(path, { withFileTypes: true });
    }
    await mkdir(staging, { mode: 0o700 });
    try {
      await include('games.json');
      for (const folder of await list('projects')) {
        if (folder.isSymbolicLink()) throw new Error('Linked project');
        if (!folder.isDirectory()) continue;
        const project = join('projects', folder.name);
        release.push(await acquireProjectLease(join(root, project)));
        for (const name of ['babelforge.project.json', 'glossary.json', 'characters.json']) await include(join(project, name));
        const translations = join(project, 'translations');
        for (const entry of await list(translations)) {
          if (entry.name.endsWith('.jsonl')) await include(join(translations, entry.name));
        }
        const metadata = join(project, '.babelforge');
        if ((await list(metadata)).length) {
          await include(join(metadata, 'inspect.json'));
          await include(join(metadata, 'validation.json'));
          const requests = join(metadata, 'pipeline');
          for (const entry of await list(requests)) if (entry.name.endsWith('.json')) await include(join(requests, entry.name));
        }
      }
      await ensureCapacity([{ dir: staging, bytes }]);
      const database = 'babelforge.db';
      snapshotDatabase(join(root, database), join(staging, database));
      await chmod(join(staging, database), 0o600);
      const files = [{ name: database, sha256: await digest(join(staging, database)) }];
      for (const name of paths) {
        const source = join(root, name);
        const file = join(staging, name);
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        await copyFile(source, file, constants.COPYFILE_EXCL);
        const sha256 = await digest(source);
        if (sha256 !== await digest(file)) throw new Error('Recovery file does not match');
        files.push({ name, sha256 });
      }
      await writeFile(join(staging, 'recovery.json'), JSON.stringify({ schema: plan.from, files }), { mode: 0o600, flag: 'wx' });
      const complete = join(parent, id);
      await rename(staging, complete);
      return complete;
    } catch (err) {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    } finally {
      for (const unlock of release.reverse()) unlock();
    }
  });
}
