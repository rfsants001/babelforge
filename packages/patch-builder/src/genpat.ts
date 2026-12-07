import { execFile } from 'node:child_process';
import { access, constants, copyFile, mkdtemp, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import { PatchBuilderError } from './errors.js';

const run = promisify(execFile);

/** VPatch stores the target mtime in the patch; pin it so the output is deterministic (ADR-011). */
const FIXED_MTIME = new Date(Date.UTC(2000, 0, 1, 12, 0, 0));
/** The VPatch format uses u32 offsets (ADR-011 §4). */
export const MAX_DIFF_FILE_BYTES = 0xffff_ffff;

async function isExecutable(p: string): Promise<boolean> {
  try {
    await access(p, constants.X_OK);
    return (await stat(p)).isFile();
  } catch {
    return false;
  }
}

/** Finds GenPat: explicit option first, then PATH. Throws BUILD_FAILED with a clear hint when missing. */
export async function locateGenPat(explicit?: string): Promise<string> {
  if (explicit !== undefined) {
    if (await isExecutable(explicit)) return explicit;
    throw new PatchBuilderError('BUILD_FAILED', `GenPat not found or not executable at "${explicit}"`);
  }
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const name of ['GenPat', 'genpat', 'GenPat.exe']) {
      const candidate = join(dir, name);
      if (await isExecutable(candidate)) return candidate;
    }
  }
  throw new PatchBuilderError(
    'BUILD_FAILED',
    'GenPat (VPatch generator, part of NSIS) not found in PATH; install NSIS or pass the genPat option',
  );
}

/** Generates a VPatch (`.pat`) that turns `original` into `target`. */
export async function generateVPatch(genPat: string, original: string, target: string, outFile: string): Promise<void> {
  for (const f of [original, target]) {
    if ((await stat(f)).size > MAX_DIFF_FILE_BYTES) {
      throw new PatchBuilderError('BUILD_FAILED', 'file larger than 4 GiB is not supported by the VPatch format');
    }
  }
  const tmp = await mkdtemp(join(tmpdir(), 'bf-genpat-'));
  try {
    const src = join(tmp, 'src.bin');
    const dst = join(tmp, 'dst.bin');
    const pat = join(tmp, 'out.pat');
    await copyFile(original, src);
    await copyFile(target, dst);
    await utimes(dst, FIXED_MTIME, FIXED_MTIME);
    try {
      await run(genPat, ['-R', '-B=64', src, dst, pat], { maxBuffer: 16 * 1024 * 1024 });
    } catch (e) {
      throw new PatchBuilderError('BUILD_FAILED', `GenPat failed: ${(e as Error).message}`);
    }
    try {
      await copyFile(pat, outFile);
    } catch {
      throw new PatchBuilderError('BUILD_FAILED', 'GenPat produced no patch file');
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
