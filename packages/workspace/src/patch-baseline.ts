import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { InstalledPatchFilesSchema, SafeRelativePathSchema } from '@babelforge/contracts';

export type OriginalFile = (path: string) => Promise<string | null>;
type InstalledBaseline = OriginalFile & { readonly paths: readonly string[] };

const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

async function fileInside(root: string, path: string): Promise<string | null> {
  try {
    const resolved = await realpath(join(root, ...SafeRelativePathSchema.parse(path).split('/')));
    const rel = relative(root, resolved);
    if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep) || !(await stat(resolved)).isFile()) {
      throw new Error('Unsafe file in installed patch baseline: ' + path);
    }
    return resolved;
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/** Uses verified originals when this project's previous patch is still installed. */
export async function installedPatchBaseline(installDir: string, patchId: string): Promise<InstalledBaseline | undefined> {
  if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(patchId)) throw new Error('Invalid installed patch id');
  const root = await realpath(installDir);
  const receipt = await fileInside(root, '.babelforge/receipts/' + patchId + '/install-receipt.json');
  if (!receipt) return undefined;
  const parsed = InstalledPatchFilesSchema.parse(JSON.parse(await readFile(receipt, 'utf8')));
  if (parsed.patchId !== patchId) throw new Error('Installed patch receipt does not match the project');
  const files = new Map(parsed.files.map(file => [file.path.toLowerCase(), file]));
  if (files.size !== parsed.files.length) throw new Error('Duplicate paths in installed patch receipt');

  const originalFile: OriginalFile = async (path) => {
    const current = await fileInside(root, path);
    const record = files.get(path.toLowerCase());
    if (!record) return current;
    if (record.op === 'remove-added' || !record.after || (await readHash(current)) !== record.after) {
      throw new Error('Installed patch file differs from its receipt: ' + path);
    }
    if (record.op === 'add') return null;
    const backup = record.backup && await fileInside(root, '.babelforge/backup/' + patchId + '/' + record.backup);
    if (!backup || !record.before || sha(await readFile(backup)) !== record.before) {
      throw new Error('Original file backup does not match the installed patch receipt: ' + path);
    }
    return backup;
  };
  return Object.assign(originalFile, { paths: parsed.files.map((file) => file.path) });
}

async function readHash(path: string | null): Promise<string | undefined> {
  return path === null ? undefined : sha(await readFile(path));
}
