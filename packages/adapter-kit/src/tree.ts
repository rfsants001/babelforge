import { createHash } from 'node:crypto';
import { readdir, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

/** Relative POSIX paths of all regular files under `dir`, sorted. Missing dir -> []. */
export async function listFiles(dir: string, rel = ''): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(join(dir, rel), { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  const out: string[] = [];
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const r = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...(await listFiles(dir, r)));
    else if (entry.isFile()) out.push(r);
  }
  return out;
}

/** Deterministic sha256 over the relative path and content of every file in the tree. */
export async function hashTree(dir: string): Promise<string> {
  const h = createHash('sha256');
  for (const f of await listFiles(dir)) {
    h.update(f).update('\0');
    h.update(createHash('sha256').update(await readFile(join(dir, f))).digest());
  }
  return h.digest('hex');
}

/** Pipeline output must stay in a workspace disjoint from the game, including resolved links. */
export async function checkedWorkDir(gameDir: string, workDir: string): Promise<string> {
  const [game, work] = await Promise.all([realpath(gameDir), realpath(workDir)]);
  const outside = (parent: string, child: string) => {
    const path = relative(parent, child);
    return path === '..' || path.startsWith('..' + sep) || isAbsolute(path);
  };
  if (!outside(game, work) || !outside(work, game)) throw new Error('Workspace overlaps the installed game');
  return work;
}
