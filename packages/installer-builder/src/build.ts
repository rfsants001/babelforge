import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { PatchManifest } from '@babelforge/contracts';
import {
  assertVerified,
  extractPatchPackage,
  readPatchPackage,
  type PatchVerification,
} from '@babelforge/patch-builder';
import { nsisRelPath, nsisString, safeFolderName } from './escape.js';

const execFileP = promisify(execFile);
const TEMPLATE_PATH = fileURLToPath(new URL('../templates/installer.nsi.hbs', import.meta.url));

export class InstallerBuilderError extends Error {
  readonly code = 'INSTALLER_FAILED' as const;
  constructor(message: string) {
    super(message);
    this.name = 'InstallerBuilderError';
  }
}

/** Optional overrides for what the wizard shows. Everything defaults to the manifest. */
export interface InstallerMeta {
  /** Installer/product name (default: manifest.name). */
  title?: string;
  authors?: string[];
  disclaimer?: string;
  /** Suggested game folder (default: the Steam common folder named after the game). */
  defaultGameDir?: string;
}

export interface BuildInstallerOptions {
  patchFile: string;
  /** bf-patcher.exe (Windows PE) to embed. */
  patcherExe: string;
  meta?: InstallerMeta;
  outFile: string;
  /** Result of verifyPatchOnCopy for exactly this patchFile; without it nothing is built. */
  verification: PatchVerification;
  /** makensis binary (default: found on PATH). */
  makensis?: string;
}

export interface BuildInstallerResult {
  outFile: string;
  sizeBytes: number;
  sha256: string;
}

export interface ScriptPaths {
  outFile: string;
  patcherExe: string;
  manifestFile: string;
  /** Directory the payload files were extracted to (each payload is at `<dir>/<payload path>`). */
  pkgDir: string;
  licenseFile: string;
}

/** Single-pass substitution: values are never re-scanned, so `{{X}}` inside a value stays inert. */
export function renderTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (_m, key: string) => {
    const v = values[key];
    if (v === undefined) throw new InstallerBuilderError(`template placeholder without value: ${key}`);
    return v;
  });
}

/** Builds the .nsi text. Every user-controlled value goes through nsisString. */
export function renderInstallerScript(manifest: PatchManifest, meta: InstallerMeta, paths: ScriptPaths, template: string): string {
  const title = meta.title ?? manifest.name;
  const authors = meta.authors ?? manifest.authors;
  const disclaimer = meta.disclaimer ?? manifest.disclaimer;
  const anchor = manifest.game.compatibleBuilds[0]?.anchorFile;
  if (anchor === undefined) throw new InstallerBuilderError('manifest has no compatible build anchor');

  // Fixed separators are template-owned (not user data); each line is escaped on its own.
  const nl = '$\\r$\\n';
  const credits = [
    nsisString(`Tradução ${manifest.language.source} → ${manifest.language.target} · versão ${manifest.version}`),
    nsisString(`Autores: ${authors.length > 0 ? authors.join(', ') : '-'}`),
    nsisString(`Licença da tradução: ${manifest.translationLicense}`),
    nsisString(disclaimer),
  ].join(`${nl}${nl}`);

  const payloadLines: string[] = [];
  for (const op of manifest.operations) {
    const rel = op.payload.split('/');
    const dir = rel.slice(0, -1).join('/');
    payloadLines.push(`  SetOutPath "$PLUGINSDIR\\pkg${dir ? `\\${nsisRelPath(dir)}` : ''}"`);
    payloadLines.push(`  File "${nsisString(join(paths.pkgDir, ...rel))}"`);
  }

  // `$PROGRAMFILES32\Steam...` is template-owned; only the game-derived folder name is user data.
  const defaultDir = meta.defaultGameDir !== undefined
    ? nsisString(meta.defaultGameDir)
    : `$PROGRAMFILES32\\Steam\\steamapps\\common\\${nsisString(safeFolderName(manifest.game.title))}`;
  return renderTemplate(template, {
    NAME: nsisString(title),
    OUT_FILE: nsisString(paths.outFile),
    DEFAULT_DIR: defaultDir,
    PATCH_ID: nsisString(manifest.patchId),
    WELCOME_TITLE: nsisString(title),
    WELCOME_TEXT: credits,
    LICENSE_FILE: nsisString(paths.licenseFile),
    PATCHER_EXE: nsisString(paths.patcherExe),
    MANIFEST_FILE: nsisString(paths.manifestFile),
    ANCHOR: nsisRelPath(anchor),
    VERSION: nsisString(manifest.version),
    PUBLISHER: nsisString(authors.join(', ')),
    PAYLOAD_FILES: payloadLines.join('\n'),
  });
}

async function assertPe(file: string): Promise<void> {
  const fh = await open(file, 'r');
  try {
    const head = Buffer.alloc(0x40);
    const { bytesRead } = await fh.read(head, 0, 0x40, 0);
    if (bytesRead < 0x40 || head.toString('latin1', 0, 2) !== 'MZ') throw new Error('no MZ header');
    const pe = Buffer.alloc(4);
    await fh.read(pe, 0, 4, head.readUInt32LE(0x3c));
    if (pe.toString('latin1') !== 'PE\0\0') throw new Error('no PE signature');
  } catch (e) {
    throw new InstallerBuilderError(`patcherExe is not a Windows executable (${(e as Error).message}): ${file}`);
  } finally {
    await fh.close();
  }
}

/** UTF-16LE with BOM: the only encoding NSIS reliably shows for a license page in a Unicode installer. */
function utf16le(text: string): Buffer {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text.replace(/\r?\n/g, '\r\n'), 'utf16le')]);
}

/**
 * Generates the NSIS installer. Refuses unless `verification` proves that exactly this `.bfpatch`
 * passed apply -> status -> uninstall on a copy (T-029).
 */
export async function buildInstaller(opts: BuildInstallerOptions): Promise<BuildInstallerResult> {
  await assertVerified(opts.verification, opts.patchFile);
  await assertPe(opts.patcherExe);
  const pkg = await readPatchPackage(opts.patchFile);
  const template = await readFile(TEMPLATE_PATH, 'utf8');

  const outFile = resolve(opts.outFile);
  const stage = await mkdtemp(join(tmpdir(), 'bf-installer-'));
  try {
    const pkgDir = join(stage, 'pkg');
    await extractPatchPackage(pkg, pkgDir);
    const licenseFile = join(stage, 'license.txt');
    const license = pkg.files.get('LICENSE-translation.txt');
    await writeFile(licenseFile, utf16le(license ? Buffer.from(license).toString('utf8') : `SPDX: ${pkg.manifest.translationLicense}`));

    const script = renderInstallerScript(
      pkg.manifest,
      opts.meta ?? {},
      { outFile, patcherExe: resolve(opts.patcherExe), manifestFile: join(pkgDir, 'manifest.json'), pkgDir, licenseFile },
      template,
    );
    const nsi = join(stage, 'installer.nsi');
    // UTF-8 BOM: makensis only reads non-ASCII script text as Unicode when the BOM is present.
    await writeFile(nsi, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(script, 'utf8')]));
    await mkdir(dirname(outFile), { recursive: true });
    try {
      await execFileP(opts.makensis ?? 'makensis', ['-V2', '-WX', nsi], { maxBuffer: 16 * 1024 * 1024 });
    } catch (e) {
      const err = e as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
      if (err.code === 'ENOENT') throw new InstallerBuilderError('makensis not found in PATH (install NSIS 3.x)');
      throw new InstallerBuilderError(`makensis failed: ${(err.stdout || err.stderr || err.message).trim().split('\n').slice(-6).join(' | ')}`);
    }
    const size = (await stat(outFile)).size;
    return { outFile, sizeBytes: size, sha256: createHash('sha256').update(await readFile(outFile)).digest('hex') };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
