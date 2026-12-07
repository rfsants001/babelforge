import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { unzipSync, zipSync, type Zippable } from 'fflate';
import { PatchManifestSchema, SafeRelativePathSchema, type PatchManifest } from '@babelforge/contracts';
import { PatchBuilderError } from './errors.js';

/**
 * `.bfpatch` container: a ZIP archive (fflate, MIT, zero dependencies) holding
 * `manifest.json`, `payload/*`, `LICENSE-translation.txt` and `README.txt`.
 */
export const MANIFEST_NAME = 'manifest.json';
const MAX_ENTRY_BYTES = 0xffff_ffff;
// A local-time Date so the DOS timestamp written by fflate is identical in every timezone.
const ZIP_MTIME = new Date(2000, 0, 1, 12, 0, 0);

export interface PatchPackage {
  manifest: PatchManifest;
  /** Every entry of the archive by name (including manifest.json). */
  files: Map<string, Uint8Array>;
}

export function writePackageBytes(files: Map<string, Uint8Array>): Uint8Array {
  const z: Zippable = {};
  for (const name of [...files.keys()].sort()) {
    const data = files.get(name)!;
    // .pat payloads are already dense; deflate everything else.
    z[name] = [data, { level: name.endsWith('.pat') ? 0 : 9, mtime: ZIP_MTIME }];
  }
  return zipSync(z);
}

function bad(message: string): PatchBuilderError {
  return new PatchBuilderError('BUILD_FAILED', `invalid .bfpatch: ${message}`);
}

/** Reads and validates a `.bfpatch`. Entry names go through the manifest path rules (no zip-slip). */
export async function readPatchPackage(file: string): Promise<PatchPackage> {
  let raw: Record<string, Uint8Array>;
  try {
    raw = unzipSync(await readFile(file), {
      filter: (f) => {
        if (f.originalSize > MAX_ENTRY_BYTES) throw new Error(`entry too large: ${f.name}`);
        return !f.name.endsWith('/');
      },
    });
  } catch (e) {
    throw bad((e as Error).message);
  }
  const files = new Map<string, Uint8Array>();
  for (const [name, data] of Object.entries(raw)) {
    if (!SafeRelativePathSchema.safeParse(name).success) throw bad(`unsafe entry name "${name}"`);
    files.set(name, data);
  }
  const m = files.get(MANIFEST_NAME);
  if (!m) throw bad('manifest.json missing');
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(m).toString('utf8'));
  } catch {
    throw bad('manifest.json is not valid JSON');
  }
  const parsed = PatchManifestSchema.safeParse(json);
  if (!parsed.success) throw bad(`manifest.json: ${parsed.error.issues[0]?.message ?? 'schema violation'}`);
  for (const op of parsed.data.operations) {
    if (!files.has(op.payload)) throw bad(`payload missing: ${op.payload}`);
  }
  return { manifest: parsed.data, files };
}

/** Extracts the package into `dir` so that `bf-patcher apply --manifest dir/manifest.json --payload dir` works. */
export async function extractPatchPackage(pkg: PatchPackage, dir: string): Promise<void> {
  for (const [name, data] of pkg.files) {
    const dest = join(dir, ...name.split('/'));
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, data);
  }
}
