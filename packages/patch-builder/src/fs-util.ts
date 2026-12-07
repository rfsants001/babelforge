import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export function sha256(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

export async function sha256File(path: string): Promise<string> {
  return sha256(await readFile(path));
}

/**
 * Relative POSIX paths of every file under `dir`, sorted. Symlinks and special files are
 * rejected: a patch must never silently follow a link out of the tree.
 */
export async function listFilesStrict(dir: string, rel = ''): Promise<string[]> {
  const out: string[] = [];
  const entries = await readdir(join(dir, rel), { withFileTypes: true });
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listFilesStrict(dir, r)));
    else if (e.isFile()) out.push(r);
    else throw new Error(`unsupported entry (symlink or special file): ${r}`);
  }
  return out;
}
