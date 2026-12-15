import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InstalledPatchIdSchema, PatchConflictDetailSchema, Sha256Schema, type BfErrorCode, type InstalledTranslation } from '@babelforge/contracts';
import { assertVerified, extractPatchPackage, readPatchPackage, runPatcher, verifyPatchOnCopy } from '@babelforge/patch-builder';
import { installedPatchBaseline } from '@babelforge/workspace';
import { z } from 'zod';

const statusMessage = z.object({
  event: z.literal('result'),
  command: z.literal('status'),
  installed: z.array(z.object({
    patchId: InstalledPatchIdSchema,
    name: z.string().max(512).optional(),
    version: z.string().max(80).optional(),
    revision: Sha256Schema.optional(),
    installedAt: z.string().max(80).optional(),
    files: z.number().int().nonnegative().optional(),
    integrity: z.enum(['verified', 'changed', 'unavailable']).optional(),
    error: z.string().optional(),
    conflicts: z.array(PatchConflictDetailSchema).max(100).optional(),
  })),
  pending: z.array(z.object({ patchId: InstalledPatchIdSchema })),
});

const errorMessage = z.object({ event: z.literal('error'), code: z.string() });

class InstalledTranslationError extends Error {
  constructor(readonly code: BfErrorCode) {
    super(code);
  }
}

function events(stdout: string): unknown[] {
  return stdout.trim().split('\n').flatMap((line) => {
    try { return [JSON.parse(line) as unknown]; } catch { return []; }
  });
}

async function invoke(bin: string, args: string[], timeout?: number): Promise<unknown[]> {
  const result = await runPatcher(bin, args, timeout);
  const messages = events(result.stdout);
  if (result.code === 0) return messages;
  const error = messages.map((item) => errorMessage.safeParse(item)).find((item) => item.success)?.data;
  if (result.code === 30 || ['UPDATE_PENDING', 'UNINSTALL_FAILED'].includes(error?.code ?? '')) {
    throw new InstalledTranslationError('PATCH_RECOVERY_REQUIRED');
  }
  if (result.code === 10 || ['UPDATE_CONFLICT', 'BACKUP_MISSING', 'BACKUP_CORRUPT', 'CORRUPT_STATE', 'NO_RECEIPT'].includes(error?.code ?? '')) {
    throw new InstalledTranslationError('PATCH_CONFLICT');
  }
  if (error?.code === 'IO_ERROR' && args[0] !== 'status') throw new InstalledTranslationError('GAME_FOLDER_WRITE_FAILED');
  if (error?.code === 'GAME_BUSY') throw new InstalledTranslationError('JOB_ALREADY_RUNNING');
  throw new InstalledTranslationError('SIDECAR_FAILED');
}

export async function readInstalledTranslations(bin: string, game: string, projectId?: string, verify = false) {
  const messages = await invoke(bin, ['status', '--game', game, ...(verify ? ['--verify'] : [])], 60_000);
  const result = messages.map((item) => statusMessage.safeParse(item)).find((item) => item.success)?.data;
  if (!result) throw new InstalledTranslationError('SIDECAR_FAILED');
  const installed: InstalledTranslation[] = result.installed.map(({ error, integrity, ...rest }) => ({
    ...rest,
    integrity: error ? 'unavailable' : integrity ?? 'unchecked',
    canUpdate: !error && rest.patchId === projectId,
  }));
  return { installed, recoveryRequired: result.pending.length > 0 };
}

export async function applyVerifiedUpdate(bin: string, game: string, patchId: string, patchFile: string): Promise<void> {
  const originalFile = await installedPatchBaseline(game, patchId);
  if (!originalFile) throw new InstalledTranslationError('PATCH_CONFLICT');
  const proof = await verifyPatchOnCopy({ installDir: game, patchFile, patcherBin: bin, originalFile });
  if (proof.patchId !== patchId) throw new InstalledTranslationError('PATCH_CONFLICT');
  const pkg = await readPatchPackage(patchFile);
  await assertVerified(proof, patchFile);
  const payload = await mkdtemp(join(tmpdir(), 'bf-install-update-'));
  try {
    await extractPatchPackage(pkg, payload);
    const args = ['--manifest', join(payload, 'manifest.json'), '--game', game, '--update'];
    await invoke(bin, ['check', ...args], 60_000);
    await invoke(bin, ['apply', ...args, '--payload', payload]);
  } finally {
    await rm(payload, { recursive: true, force: true });
  }
}

export async function restoreTranslation(bin: string, game: string, patchId: string): Promise<void> {
  await invoke(bin, ['uninstall', '--strict', '--game', game, '--patch-id', patchId]);
}
