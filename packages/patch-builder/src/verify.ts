import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PatchBuilderError } from './errors.js';
import { sha256 } from './fs-util.js';
import { extractPatchPackage, readPatchPackage } from './package.js';

export interface VerifyPatchOptions {
  /** Pristine game folder. Only the patch targets and the anchor are copied; it is never written to. */
  installDir: string;
  patchFile: string;
  /** Native bf-patcher binary runnable on this machine (Linux build in CI/tests, .exe on Windows). */
  patcherBin: string;
  /** Resolves pristine source files when updating a patch that is already installed. */
  originalFile?: (relative: string) => Promise<string | null>;
  /** Per command timeout, ms. Default 60 s. */
  timeoutMs?: number;
}

/** Proof that a `.bfpatch` survived apply -> status -> uninstall on a copy. Only issued by verifyPatchOnCopy. */
export interface PatchVerification {
  readonly patchFile: string;
  readonly patchSha256: string;
  readonly patchId: string;
  readonly checkedFiles: number;
  readonly verifiedAt: string;
}

const issued = new WeakSet<object>();

/** True only for objects returned by verifyPatchOnCopy in this process. */
export function isIssuedVerification(v: unknown): v is PatchVerification {
  return typeof v === 'object' && v !== null && issued.has(v);
}

/** Throws PATCH_TEST_FAILED unless `v` is a genuine verification of exactly the bytes of `patchFile` (checked again). */
export async function assertVerified(v: unknown, patchFile: string): Promise<PatchVerification> {
  if (!isIssuedVerification(v)) {
    throw new PatchBuilderError('PATCH_TEST_FAILED', 'patch was not verified on a copy (run verifyPatchOnCopy first)');
  }
  if (sha256(await readFile(patchFile)) !== v.patchSha256) {
    throw new PatchBuilderError('PATCH_TEST_FAILED', 'patch file changed after it was verified');
  }
  return v;
}

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

function runPatcher(bin: string, args: string[], timeout: number): Promise<Run> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (err, stdout, stderr) => {
      if (!err) return resolve({ code: 0, stdout, stderr });
      const e = err as NodeJS.ErrnoException & { code?: number | string };
      if (typeof e.code === 'number') return resolve({ code: e.code, stdout, stderr });
      reject(new PatchBuilderError('SIDECAR_FAILED', `cannot run bf-patcher (${bin}): ${err.message}`));
    });
  });
}

/** Path -> sha256 (files) / null (directories), whole tree. */
async function snapshot(root: string, rel = '', acc = new Map<string, string | null>()): Promise<Map<string, string | null>> {
  for (const e of await readdir(join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      acc.set(r, null);
      await snapshot(root, r, acc);
    } else {
      acc.set(r, sha256(await readFile(join(root, r))));
    }
  }
  return acc;
}

function diffSnapshots(a: Map<string, string | null>, b: Map<string, string | null>): string[] {
  const problems: string[] = [];
  for (const [k, v] of a) {
    if (!b.has(k)) problems.push(`missing after uninstall: ${k}`);
    else if (b.get(k) !== v) problems.push(`differs from baseline: ${k}`);
  }
  for (const k of b.keys()) if (!a.has(k)) problems.push(`left behind after uninstall: ${k}`);
  return problems;
}

function fail(step: string, run: Run): PatchBuilderError {
  const tail = (run.stdout.trim().split('\n').pop() ?? '') || run.stderr.trim();
  return new PatchBuilderError('PATCH_TEST_FAILED', `bf-patcher ${step} exited ${run.code}: ${tail}`);
}

/**
 * RF-23: copies only the target files (and the anchor) to a temp dir, runs
 * `bf-patcher apply` -> `status` -> `uninstall` and compares with the baseline byte by byte.
 * Any divergence throws PATCH_TEST_FAILED.
 */
export async function verifyPatchOnCopy(opts: VerifyPatchOptions): Promise<PatchVerification> {
  const timeout = opts.timeoutMs ?? 60_000;
  const patchBytes = await readFile(opts.patchFile);
  const pkg = await readPatchPackage(opts.patchFile);
  const m = pkg.manifest;
  const tmp = await mkdtemp(join(tmpdir(), 'bf-verify-'));
  try {
    const game = join(tmp, 'game');
    const payload = join(tmp, 'pkg');
    await mkdir(game, { recursive: true });
    await extractPatchPackage(pkg, payload);

    const targets = new Set<string>(m.game.compatibleBuilds.map((b) => b.anchorFile));
    for (const op of m.operations) if (op.op !== 'add') targets.add(op.path);
    for (const rel of targets) {
      const source = opts.originalFile ? await opts.originalFile(rel) : join(opts.installDir, ...rel.split('/'));
      if (!source) throw new PatchBuilderError('PATCH_TEST_FAILED', `target file missing in the original install: ${rel}`);
      const dest = join(game, ...rel.split('/'));
      await mkdir(dirname(dest), { recursive: true });
      try {
        await copyFile(source, dest);
      } catch {
        throw new PatchBuilderError('PATCH_TEST_FAILED', `target file missing in the original install: ${rel}`);
      }
    }
    const baseline = await snapshot(game);
    const manifestPath = join(payload, 'manifest.json');

    const apply = await runPatcher(opts.patcherBin, ['apply', '--manifest', manifestPath, '--game', game, '--payload', payload], timeout);
    if (apply.code !== 0) throw fail('apply', apply);

    for (const op of m.operations) {
      const got = sha256(await readFile(join(game, ...op.path.split('/'))));
      if (got !== op.targetHash) {
        throw new PatchBuilderError('PATCH_TEST_FAILED', `${op.path}: hash after apply does not match targetHash`);
      }
    }

    const status = await runPatcher(opts.patcherBin, ['status', '--game', game], timeout);
    if (status.code !== 0) throw fail('status', status);
    const result = status.stdout.split('\n').filter(Boolean).map((l) => {
      try {
        return JSON.parse(l) as { event?: string; installed?: { patchId?: string }[]; pending?: unknown[] };
      } catch {
        return {};
      }
    }).find((e) => e.event === 'result');
    if (!result?.installed?.some((i) => i.patchId === m.patchId) || (result.pending?.length ?? 0) > 0) {
      throw new PatchBuilderError('PATCH_TEST_FAILED', 'bf-patcher status does not report the patch as cleanly installed');
    }

    const un = await runPatcher(opts.patcherBin, ['uninstall', '--game', game, '--patch-id', m.patchId], timeout);
    if (un.code !== 0) throw fail('uninstall', un);

    const problems = diffSnapshots(baseline, await snapshot(game));
    if (problems.length > 0) {
      throw new PatchBuilderError('PATCH_TEST_FAILED', `tree differs from baseline after uninstall: ${problems.slice(0, 5).join('; ')}`);
    }

    const v: PatchVerification = Object.freeze({
      patchFile: opts.patchFile,
      patchSha256: sha256(patchBytes),
      patchId: m.patchId,
      checkedFiles: targets.size,
      verifiedAt: new Date().toISOString(),
    });
    issued.add(v);
    return v;
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
