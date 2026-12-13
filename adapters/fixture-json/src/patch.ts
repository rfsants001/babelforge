import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { installedPatchBaseline, listFiles, sourceHash } from '@babelforge/adapter-kit';
import type {
  AdapterContext, ApplyResult, BuildResult, Segment, ValidationIssue, VerifyResult,
} from '@babelforge/contracts';
import { extractFromRoot, readSignature, SIGNATURE_FILE, textPath, TEXT_FILES, type Signature, type TextFileId } from './extract.js';
import { setAtPointer } from './pointer.js';

export class AdapterError extends Error {
  constructor(readonly code: 'SOURCE_HASH_MISMATCH' | 'BUILD_FAILED' | 'ENGINE_UNKNOWN', message: string) {
    super(message);
    this.name = 'AdapterError';
  }
}

export async function requireSignature(root: string): Promise<Signature> {
  const sig = await readSignature(root);
  if (!sig) throw new AdapterError('ENGINE_UNKNOWN', `${SIGNATURE_FILE} not found or invalid`);
  return sig;
}

/** Only these statuses may reach the game files. */
const isApplicable = (s: Segment): boolean => s.status === 'translated' || s.status === 'reviewed';

const fileIdOf = (segmentId: string): string => segmentId.slice(0, segmentId.indexOf(':'));
const pointerOf = (segmentId: string): string => segmentId.slice(segmentId.indexOf(':') + 1);

/**
 * Applies translated/reviewed targets onto copies of the text files in workDir/applied.
 * For each applicable segment the sourceHash of the CURRENT extraction is recomputed;
 * if it differs from segment.sourceHash (or the id no longer exists) the whole apply
 * fails with SOURCE_HASH_MISMATCH before anything is written: the game changed under
 * the translation and the segment needs review.
 * Output keeps key order, 2-space indentation, final "\n", UTF-8 without BOM.
 */
export async function applySegments(ctx: AdapterContext, segments: Segment[]): Promise<ApplyResult> {
  const root = ctx.game.installDir;
  const sig = await requireSignature(root);
  const original = ctx.project.id ? await installedPatchBaseline(root, ctx.project.id) : undefined;
  const current = new Map((await extractFromRoot(root, sig, original)).map((s) => [s.id, s]));
  const todo = segments.filter(isApplicable);

  const mismatched = todo.filter((s) => {
    const cur = current.get(s.id);
    return !cur || sourceHash(cur.source) !== s.sourceHash;
  });
  if (mismatched.length > 0) {
    const ids = mismatched.slice(0, 5).map((s) => s.id).join(', ');
    throw new AdapterError(
      'SOURCE_HASH_MISMATCH',
      `${mismatched.length} segment(s) no longer match the game source (review required): ${ids}`,
    );
  }

  const appliedDir = join(ctx.workDir, 'applied');
  await rm(appliedDir, { recursive: true, force: true });

  const byFile = new Map<TextFileId, Segment[]>();
  for (const s of todo) {
    const id = fileIdOf(s.id) as TextFileId;
    byFile.set(id, [...(byFile.get(id) ?? []), s]);
  }

  const appliedFiles: string[] = [];
  for (const id of TEXT_FILES) {
    const group = byFile.get(id);
    if (!group) continue;
    const rel = textPath(sig, id);
    const path = original ? await original(rel) : join(root, rel);
    if (!path) throw new AdapterError('SOURCE_HASH_MISMATCH', 'Original text file is missing: ' + rel);
    const raw = await readFile(path, 'utf8');
    const data: unknown = JSON.parse(raw.startsWith('﻿') ? raw.slice(1) : raw);
    for (const s of group) setAtPointer(data, pointerOf(s.id), s.target);
    const out = join(appliedDir, rel);
    await mkdir(dirname(out), { recursive: true });
    await writeFile(out, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    appliedFiles.push(rel);
  }
  return { appliedFiles, appliedSegments: todo.length, skippedSegments: segments.length - todo.length };
}

/** Copies workDir/applied to workDir/build keeping relative paths (binary-diff input). */
export async function buildFromApplied(ctx: AdapterContext): Promise<BuildResult> {
  const applied = join(ctx.workDir, 'applied');
  const build = join(ctx.workDir, 'build');
  await rm(build, { recursive: true, force: true });
  const files = await listFiles(applied);
  for (const f of files) {
    await mkdir(dirname(join(build, f)), { recursive: true });
    await copyFile(join(applied, f), join(build, f));
  }
  return { outputs: files, strategy: 'binary-diff' };
}

/** Re-extracts from workDir/build and checks every applicable target is present. */
export async function verifyBuild(ctx: AdapterContext, segments: Segment[]): Promise<VerifyResult> {
  const sig = await requireSignature(ctx.game.installDir);
  const built = new Map((await extractFromRoot(join(ctx.workDir, 'build'), sig)).map((s) => [s.id, s]));
  const todo = segments.filter(isApplicable);
  const issues: ValidationIssue[] = [];
  for (const s of todo) {
    const b = built.get(s.id);
    // Whitespace-only/empty targets are not extractable; they can't be verified by re-extraction.
    if (s.target.trim() === '') continue;
    if (!b) {
      issues.push({ rule: 'encoding', severity: 'error', segmentId: s.id, message: 'segment missing from build' });
    } else if (b.source !== s.target) {
      issues.push({ rule: 'encoding', severity: 'error', segmentId: s.id, message: 'build text differs from target' });
    }
  }
  return { ok: issues.length === 0, checkedSegments: todo.length, issues };
}
