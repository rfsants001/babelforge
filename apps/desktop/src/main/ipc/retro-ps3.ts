import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, open, readdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import type { RetroImage, RetroProfile } from '@babelforge/contracts';
import { hashMedia, isPs3Asset, readBytes, RetroError } from './retro-media.js';
import { writeOutput, type Edit } from './retro-patch.js';

const BOOT = 'PS3_GAME/USRDIR/EBOOT.BIN';
type Entry = { path: string; bytes: number; sha256: string };
type Tree = { image: RetroImage; entries: Entry[] };

const pathKey = (path: string) => path.toUpperCase();
const safeName = (name: string) => !/[<>:"/\\|?*]/.test(name) && !/[. ]$/.test(name) && Array.from(name).every((char) => char.charCodeAt(0) >= 32)
  && !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name);

const digest = (entries: readonly Entry[]) => createHash('sha256').update(JSON.stringify(entries)).digest('hex');

export async function assertOutsideSource(source: string, selected: string): Promise<void> {
  const rel = relative(source, await realpath(selected));
  if (!rel || !isAbsolute(rel) && rel.split(/[\\/]/)[0] !== '..') {
    throw new RetroError('PATH_NOT_APPROVED', 'Choose a destination outside the original PS3 folder');
  }
}

export async function inspectPs3Folder(root: string): Promise<Tree> {
  const names: string[] = [];
  const traverse = async (dir: string, depth: number): Promise<void> => {
    if (depth > 30) throw new RetroError('VALIDATION_FAILED', 'PS3 folder exceeds supported depth');
    for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
      if (!safeName(entry.name)) throw new RetroError('VALIDATION_FAILED', 'Unsupported PS3 file name');
      const path = dir ? dir + '/' + entry.name : entry.name;
      if (entry.isDirectory()) await traverse(path, depth + 1);
      else if (entry.isFile()) names.push(path);
      else throw new RetroError('PATH_NOT_APPROVED', 'PS3 folders require regular files');
      if (names.length > 100000) throw new RetroError('VALIDATION_FAILED', 'PS3 folder exceeds supported file count');
    }
  };
  for (const key of ['PS3_DISC.SFB', 'PS3_GAME/PARAM.SFO', BOOT]) {
    if (!(await lstat(join(root, key)).catch(() => undefined))?.isFile()) {
      throw new RetroError('ENGINE_UNKNOWN', 'Choose the root of a readable PS3 disc folder');
    }
  }
  await traverse('', 0);
  names.sort();
  if (new Set(names.map(pathKey)).size !== names.length) throw new RetroError('VALIDATION_FAILED', 'Ambiguous PS3 folder paths');
  const entries: Entry[] = [];
  let bytes = 0;
  for (const path of names) {
    const handle = await open(join(root, path), 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw new RetroError('GAME_NOT_FOUND', 'PS3 file was moved');
      entries.push({ path, bytes: stat.size, sha256: await hashMedia(handle) });
      bytes += stat.size;
    } finally {
      await handle.close();
    }
  }
  return {
    entries, image: {
      name: basename(root), platform: 'ps3', format: 'ps3-folder', patch: 'xdelta', bytes, sha256: digest(entries),
    },
  };
}

export async function readPs3Text(root: string, entries: readonly Entry[], profile: RetroProfile): Promise<Buffer[]> {
  const files = new Map(entries.map((entry) => [pathKey(entry.path), entry]));
  const slots = new Map<string, RetroProfile['slots']>();
  const ids = new Set<string>();
  for (const slot of profile.slots) {
    const key = pathKey(slot.file ?? '');
    const entry = files.get(key);
    if (!entry || !isPs3Asset(key) || ids.has(slot.id)
      || slot.capacity <= Number(slot.terminated) || slot.offset + slot.capacity > entry.bytes) {
      throw new RetroError('VALIDATION_FAILED', 'PS3 text slot must be within the named readable asset', slot.id);
    }
    const group = slots.get(key) ?? [];
    group.push(slot);
    slots.set(key, group);
    ids.add(slot.id);
  }
  const buffers = new Map<string, Buffer>();
  for (const [key, group] of slots) {
    const file = await open(join(root, files.get(key)!.path), 'r');
    try {
      let end = 0;
      for (const slot of group.sort((a, b) => a.offset - b.offset)) {
        if (slot.offset < end) throw new RetroError('VALIDATION_FAILED', 'Overlapping PS3 slots', slot.id);
        buffers.set(slot.id, await readBytes(file, slot.offset, slot.capacity));
        end = slot.offset + slot.capacity;
      }
    } finally {
      await file.close();
    }
  }
  return profile.slots.map((slot) => buffers.get(slot.id)!);
}

export function ps3Boot(root: string): string {
  return join(root, BOOT);
}

export async function exportPs3Folder(
  source: string, destination: string, patches: string, tree: Tree, profile: RetroProfile,
  targets: readonly Edit[], targetLanguage: string,
): Promise<{ hash: string; manifest: string }> {
  const grouped = new Map<string, Edit[]>();
  profile.slots.forEach((slot, index) => {
    const key = pathKey(slot.file!);
    const edits = grouped.get(key) ?? [];
    edits.push(targets[index]!);
    grouped.set(key, edits);
  });
  await mkdir(patches);
  const changes: { file: string; patch: string; sourceSha256: string; targetSha256: string }[] = [];
  const outputEntries: Entry[] = [];
  for (const entry of tree.entries) {
    const from = join(source, entry.path);
    const output = join(destination, entry.path);
    const edits = grouped.get(pathKey(entry.path));
    await mkdir(dirname(output), { recursive: true });
    if (!edits) {
      await copyFile(from, output);
      const copy = await open(output, 'r');
      try {
        if (await hashMedia(copy) !== entry.sha256) throw new RetroError('SOURCE_HASH_MISMATCH', 'PS3 source changed while copying');
      } finally {
        await copy.close();
      }
      outputEntries.push(entry);
      continue;
    }
    const patch = `asset-${changes.length + 1}.xdelta`;
    const file = await open(from, 'r');
    try {
      const targetSha256 = await writeOutput(file, { ...tree.image, ...entry }, edits.sort((a, b) => a.offset - b.offset), output, join(patches, patch));
      changes.push({ file: entry.path, patch, sourceSha256: entry.sha256, targetSha256 });
      outputEntries.push({ ...entry, sha256: targetSha256 });
    } finally {
      await file.close();
    }
  }
  const hash = digest(outputEntries);
  const manifest = join(patches, 'translation.json');
  await writeFile(manifest, JSON.stringify({
    version: 1, title: profile.title, sourceLanguage: profile.sourceLanguage, targetLanguage, platform: 'ps3',
    sourceSha256: tree.image.sha256, targetSha256: hash, assets: changes,
  }, null, 2) + '\n', { flag: 'wx' });
  return { hash, manifest };
}
