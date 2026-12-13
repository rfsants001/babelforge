import { readFile } from 'node:fs/promises';
import { isAbsolute, join, posix, relative } from 'node:path';
import { z } from 'zod';
import type { ExtractedSegment } from '@babelforge/contracts';
import { toPointer } from './pointer.js';

export const SIGNATURE_FILE = 'babelforge-fixture.json';
export const TEXT_FILES = ['dialogue', 'ui', 'items'] as const;
export type TextFileId = (typeof TEXT_FILES)[number];

export const SignatureSchema = z.object({
  engine: z.literal('fixture-json'),
  version: z.string().optional(),
  title: z.string().optional(),
  textDir: z.string().min(1).default('data/text'),
});
export type Signature = z.infer<typeof SignatureSchema>;

/** Reads and validates the signature; null when missing/invalid or textDir escapes the install. */
export async function readSignature(root: string): Promise<Signature | null> {
  try {
    const sig = SignatureSchema.parse(JSON.parse(await readFile(join(root, SIGNATURE_FILE), 'utf8')));
    const rel = relative(root, join(root, sig.textDir));
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return null;
    return sig;
  } catch {
    return null;
  }
}

/** Path of a text file relative to the install root, always with `/`. */
export function textPath(sig: Signature, id: TextFileId): string {
  return posix.normalize(posix.join(sig.textDir.replace(/\\/g, '/'), `${id}.json`));
}

type Json = unknown;
const isObj = (v: Json): v is Record<string, Json> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Which string leaves of each file are translatable. */
function isTranslatable(file: TextFileId, tokens: readonly string[]): boolean {
  const key = tokens[tokens.length - 1] ?? '';
  switch (file) {
    case 'dialogue':
      return key === 'text';
    case 'items':
      return key === 'name' || key === 'description';
    case 'ui':
      return true;
  }
}

/** Document-order walk; `parent` is the object that directly holds the string. */
function walk(
  node: Json, tokens: string[], parents: Json[], visit: (tokens: string[], value: string, parents: Json[]) => void,
): void {
  if (typeof node === 'string') {
    visit(tokens, node, parents);
  } else if (Array.isArray(node)) {
    node.forEach((child, i) => walk(child, [...tokens, String(i)], [...parents, node], visit));
  } else if (isObj(node)) {
    for (const [k, child] of Object.entries(node)) walk(child, [...tokens, k], [...parents, node], visit);
  }
}

/**
 * Extracts segments from one parsed text file.
 * Strings that are empty or whitespace-only are skipped: there is nothing to
 * translate, and skipping keeps them out of the workspace entirely (apply never
 * touches them, so they survive the round-trip byte for byte).
 * ID format: `<fileId>:<RFC 6901 pointer>`, e.g. `dialogue:/0/lines/2/text`.
 */
export function extractFromData(
  sig: Signature, fileId: TextFileId, data: Json,
): ExtractedSegment[] {
  const out: ExtractedSegment[] = [];
  const file = textPath(sig, fileId);
  walk(data, [], [], (tokens, value, parents) => {
    if (value.trim() === '' || !isTranslatable(fileId, tokens)) return;
    const holder = parents[parents.length - 1];
    const context: ExtractedSegment['context'] = { file, key: tokens[tokens.length - 1] as string };
    if (isObj(holder) && typeof holder['speaker'] === 'string' && holder['speaker'] !== '') {
      context.speaker = holder['speaker'];
    }
    if (fileId === 'dialogue') {
      const scene = parents[1]; // root array -> scene object
      if (isObj(scene) && typeof scene['id'] === 'string') context.scene = scene['id'];
    }
    out.push({ id: `${fileId}:${toPointer(tokens)}`, source: value, context, tokenProfile: 'default' });
  });
  return out;
}

/** Extracts every segment under `root` (the game install or a build dir). Missing files are skipped. */
export async function extractFromRoot(root: string, sig: Signature, original?: (path: string) => Promise<string | null>): Promise<ExtractedSegment[]> {
  const out: ExtractedSegment[] = [];
  for (const id of TEXT_FILES) {
    let raw: string;
    try {
      const rel = textPath(sig, id);
      const path = original ? await original(rel) : join(root, rel);
      if (!path) continue;
      raw = await readFile(path, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw e;
    }
    out.push(...extractFromData(sig, id, JSON.parse(raw.startsWith('\uFEFF') ? raw.slice(1) : raw)));
  }
  return out;
}
