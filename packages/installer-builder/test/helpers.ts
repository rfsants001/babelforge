import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPatch, verifyPatchOnCopy, type PatchMeta, type PatchVerification } from '@babelforge/patch-builder';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE_GAME = join(here, '../../../fixtures/fixture-game-json/game');
const SIDECARS = join(here, '../../../sidecars');
const NATIVE = join(SIDECARS, 'target/debug/bf-patcher');
const WIN_EXE = join(SIDECARS, 'target/x86_64-pc-windows-msvc/release/bf-patcher.exe');

export const META: PatchMeta = {
  patchId: '01HZY3K8Q4N5P6R7S8T9V0W1X2',
  name: 'Tradução PT-BR — Fixture Game',
  version: '1.0.0',
  game: { title: 'Fixture Game', stores: [{ store: 'manual' }], gameBuildId: 'fixture-1', anchorFile: 'FixtureGame.exe' },
  language: { source: 'en', target: 'pt-BR' },
  authors: ['tester'],
  translationLicense: 'CC-BY-4.0',
  generator: { name: 'babelforge', version: '0.1.0', adapterId: 'fixture-json', adapterVersion: '0.1.0' },
  disclaimer: 'Jogo e marcas pertencem aos respectivos donos.',
  createdAt: '2026-12-07T12:00:00Z',
};

export function nativePatcher(): string {
  if (!existsSync(NATIVE)) execFileSync('cargo', ['build', '-p', 'bf-patcher'], { cwd: SIDECARS, stdio: 'ignore' });
  return NATIVE;
}

/** The real Windows bf-patcher.exe (cargo-xwin); a minimal PE stub when the cross toolchain is unavailable. */
export async function windowsPatcher(dir: string): Promise<{ path: string; real: boolean }> {
  if (!existsSync(WIN_EXE)) {
    try {
      execFileSync('cargo', ['xwin', 'build', '--release', '--target', 'x86_64-pc-windows-msvc', '-p', 'bf-patcher'], {
        cwd: SIDECARS,
        stdio: 'ignore',
        timeout: 900_000,
      });
    } catch {
      /* fall through to the stub */
    }
  }
  if (existsSync(WIN_EXE)) return { path: WIN_EXE, real: true };
  const stub = Buffer.alloc(0x200);
  stub.write('MZ', 0, 'latin1');
  stub.writeUInt32LE(0x80, 0x3c);
  stub.write('PE\0\0', 0x80, 'latin1');
  const path = join(dir, 'bf-patcher.exe');
  await writeFile(path, stub);
  return { path, real: false };
}

export interface Built {
  root: string;
  patchFile: string;
  verification: PatchVerification;
  cleanup(): Promise<void>;
}

/** fixture game -> translated build -> .bfpatch -> verifyPatchOnCopy with the native patcher. */
export async function makeVerifiedPatch(meta: PatchMeta = META): Promise<Built> {
  const root = await mkdtemp(join(tmpdir(), 'bf-ib-'));
  const installDir = join(root, 'game');
  const buildDir = join(root, 'build');
  await cp(FIXTURE_GAME, installDir, { recursive: true });
  for (const f of ['data/text/ui.json', 'data/text/items.json']) {
    await mkdir(dirname(join(buildDir, f)), { recursive: true });
    await cp(join(installDir, f), join(buildDir, f));
    const p = join(buildDir, f);
    await writeFile(p, (await readFile(p, 'utf8')).replace(/: "/g, ': "PT '));
  }
  const patchFile = join(root, 'pt.bfpatch');
  await buildPatch({ installDir, buildDir, outFile: patchFile, meta });
  const verification = await verifyPatchOnCopy({ installDir, patchFile, patcherBin: nativePatcher() });
  return { root, patchFile, verification, cleanup: () => rm(root, { recursive: true, force: true }) };
}
