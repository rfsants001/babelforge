import { realpath } from 'node:fs/promises';
import path from 'node:path';

/**
 * Returns true when `candidate` resolves (following symlinks and junctions)
 * to `root` or to a path inside it. Missing paths and paths on another drive
 * are rejected.
 */
export async function isInside(root: string, candidate: string): Promise<boolean> {
  let realRoot: string;
  let realCandidate: string;
  try {
    realRoot = await realpath(root);
    realCandidate = await realpath(candidate);
  } catch {
    return false;
  }
  const rel = path.relative(realRoot, realCandidate);
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith(`..${path.sep}`);
}

export const PathGuard = { isInside } as const;
