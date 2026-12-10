import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  PatchManifestSchema,
  type LocateStrategy,
  type PatchManifest,
  type PatchOperation,
} from '@babelforge/contracts';
import { PatchBuilderError } from './errors.js';
import { listFilesStrict, sha256 } from './fs-util.js';
import { generateVPatch, locateGenPat } from './genpat.js';
import { writePackageBytes } from './package.js';

export interface PatchMeta {
  patchId: string;
  name: string;
  version: string;
  game: {
    title: string;
    stores?: PatchManifest['game']['stores'];
    /** Game/baseline build id (store build id or the game's own version string). */
    gameBuildId?: string;
    /** File of the original install used as version anchor, relative to installDir. */
    anchorFile: string;
    /** Defaults to `[{ kind: 'manual' }]`. */
    locate?: LocateStrategy[];
  };
  language: PatchManifest['language'];
  authors: string[];
  translationLicense: string;
  /** Full text of the translation license, written to LICENSE-translation.txt. */
  translationLicenseText?: string;
  generator: PatchManifest['generator'];
  disclaimer: string;
  createdAt?: string;
}

export interface BuildPatchOptions {
  /** Pristine game folder (read only). */
  installDir: string;
  /** Adapter output (`workDir/build`): only the files that differ from the original are packaged. */
  buildDir: string;
  outFile: string;
  meta: PatchMeta;
  /** Path to GenPat; defaults to the one found on PATH. */
  genPat?: string;
  /** Resolves pristine source files when updating a patch that is already installed. */
  originalFile?: (relative: string) => Promise<string | null>;
}

export interface BuildPatchResult {
  outFile: string;
  manifest: PatchManifest;
  sha256: string;
  counts: { diff: number; add: number; unchanged: number };
}

async function readIfExists(path: string): Promise<Buffer | null> {
  try {
    if (!(await stat(path)).isFile()) return null;
    return await readFile(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

function readme(meta: PatchMeta): string {
  return [
    meta.name,
    `Version ${meta.version}`,
    `Authors: ${meta.authors.join(', ') || '-'}`,
    `Translation license: ${meta.translationLicense}`,
    '',
    meta.disclaimer,
    '',
    'This package contains only differences (binary diffs) and new files. It does not contain the original game files.',
    '',
  ].join('\n');
}

/**
 * Compares every file of `buildDir` with `installDir` and writes a `.bfpatch`:
 * modified -> VPatch diff (never the whole original), new -> `add`, identical -> ignored.
 */
export async function buildPatch(opts: BuildPatchOptions): Promise<BuildPatchResult> {
  const { installDir, buildDir, outFile, meta } = opts;
  const genPat = await locateGenPat(opts.genPat);
  const originalFile = (rel: string) => opts.originalFile ? opts.originalFile(rel) : Promise.resolve(join(installDir, ...rel.split('/')));
  const anchorPath = await originalFile(meta.game.anchorFile);
  const anchor = anchorPath === null ? null : await readIfExists(anchorPath);
  if (!anchor) {
    throw new PatchBuilderError('BUILD_FAILED', `anchor file not found in install dir: ${meta.game.anchorFile}`);
  }

  const files = new Map<string, Uint8Array>();
  const operations: PatchOperation[] = [];
  const counts = { diff: 0, add: 0, unchanged: 0 };
  const tmp = await mkdtemp(join(tmpdir(), 'bf-patchbuild-'));
  try {
    for (const rel of await listFilesStrict(buildDir)) {
      const built = await readFile(join(buildDir, ...rel.split('/')));
      const sourcePath = await originalFile(rel);
      const original = sourcePath === null ? null : await readIfExists(sourcePath);
      const idx = String(operations.length + 1).padStart(4, '0');
      if (original === null) {
        const payload = `payload/${idx}.bin`;
        files.set(payload, built);
        operations.push({ op: 'add', path: rel, targetHash: sha256(built), payload });
        counts.add++;
      } else if (original.equals(built)) {
        counts.unchanged++;
      } else {
        const payload = `payload/${idx}.pat`;
        const patFile = join(tmp, `${idx}.pat`);
        await generateVPatch(genPat, sourcePath!, join(buildDir, ...rel.split('/')), patFile);
        files.set(payload, await readFile(patFile));
        operations.push({ op: 'diff', path: rel, sourceHash: sha256(original), targetHash: sha256(built), payload });
        counts.diff++;
      }
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
  if (operations.length === 0) {
    throw new PatchBuilderError('BUILD_FAILED', 'build output is identical to the original: nothing to patch');
  }

  const manifestInput = {
    schemaVersion: 1,
    patchId: meta.patchId,
    name: meta.name,
    version: meta.version,
    game: {
      title: meta.game.title,
      stores: meta.game.stores ?? [],
      compatibleBuilds: [
        {
          ...(meta.game.gameBuildId !== undefined ? { storeBuildId: meta.game.gameBuildId } : {}),
          anchorFile: meta.game.anchorFile,
          anchorHash: sha256(anchor),
        },
      ],
      locate: meta.game.locate ?? [{ kind: 'manual' }],
    },
    language: meta.language,
    authors: meta.authors,
    translationLicense: meta.translationLicense,
    generator: meta.generator,
    operations,
    createdAt: meta.createdAt ?? new Date().toISOString(),
    disclaimer: meta.disclaimer,
  };
  const parsed = PatchManifestSchema.safeParse(manifestInput);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    throw new PatchBuilderError('BUILD_FAILED', `invalid manifest: ${i?.path.join('.') ?? ''} ${i?.message ?? ''}`.trim());
  }
  const manifest = parsed.data;

  files.set('manifest.json', Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8'));
  files.set(
    'LICENSE-translation.txt',
    Buffer.from(`${meta.translationLicenseText ?? `Translation license (SPDX): ${meta.translationLicense}`}\n`, 'utf8'),
  );
  files.set('README.txt', Buffer.from(readme(meta), 'utf8'));

  const bytes = writePackageBytes(files);
  await mkdir(dirname(outFile), { recursive: true });
  await writeFile(outFile, bytes);
  return { outFile, manifest, sha256: sha256(bytes), counts };
}
