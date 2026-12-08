import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertVerified, buildPatch, isIssuedVerification, readPatchPackage, verifyPatchOnCopy } from '../src/index.js';
import { writePackageBytes } from '../src/package.js';
import { META, ensurePatcher, makeScenario, type Scenario } from './helpers.js';

let sc: Scenario;
let bin: string;
beforeAll(() => {
  bin = ensurePatcher();
}, 300_000);
beforeEach(async () => {
  sc = await makeScenario();
});
afterEach(() => sc.cleanup());

const patch = () => join(sc.root, 'pt.bfpatch');
const build = () => buildPatch({ installDir: sc.installDir, buildDir: sc.buildDir, outFile: patch(), meta: META });
const verify = () => verifyPatchOnCopy({ installDir: sc.installDir, patchFile: patch(), patcherBin: bin });

describe('verifyPatchOnCopy (fixture-json -> build -> patch -> verify)', () => {
  it('passes for the real fixture and issues a verification token', async () => {
    await build();
    const v = await verify();
    expect(v).toMatchObject({ patchId: META.patchId, checkedFiles: 4 });
    expect(isIssuedVerification(v)).toBe(true);
    expect(isIssuedVerification({ ...v })).toBe(false);
    await expect(assertVerified(v, patch())).resolves.toBe(v);
    await expect(assertVerified({ ...v }, patch())).rejects.toMatchObject({ code: 'PATCH_TEST_FAILED' });
  });

  it('also handles add operations (created files and dirs are removed on uninstall)', async () => {
    await mkdir(join(sc.buildDir, 'data/pt-BR'), { recursive: true });
    await writeFile(join(sc.buildDir, 'data/pt-BR/extra.txt'), 'novo\n');
    await build();
    await expect(verify()).resolves.toBeDefined();
  });

  it('never touches the real install dir', async () => {
    await build();
    const before = await readFile(join(sc.installDir, 'data/text/ui.json'));
    await verify();
    expect((await readFile(join(sc.installDir, 'data/text/ui.json'))).equals(before)).toBe(true);
  });

  it('fails with PATCH_TEST_FAILED when a .pat was tampered with', async () => {
    await build();
    const pkg = await readPatchPackage(patch());
    const name = pkg.manifest.operations[0]!.payload;
    const pat = Buffer.from(pkg.files.get(name)!);
    const mid = Math.floor(pat.length / 2);
    for (let i = mid; i < mid + 8; i++) pat[i] = pat[i]! ^ 0xff;
    pkg.files.set(name, pat);
    await writeFile(patch(), writePackageBytes(pkg.files));
    await expect(verify()).rejects.toMatchObject({ code: 'PATCH_TEST_FAILED' });
  });

  it('fails when the install does not match the baseline of the patch', async () => {
    await build();
    const f = join(sc.installDir, 'data/text/ui.json');
    await writeFile(f, `${await readFile(f, 'utf8')} `);
    await expect(verify()).rejects.toThrow(/exited 10/);
  });

  it('fails when a target is missing from the install', async () => {
    await build();
    await expect(
      verifyPatchOnCopy({ installDir: join(sc.root, 'empty'), patchFile: patch(), patcherBin: bin }),
    ).rejects.toThrow(/missing in the original install/);
  });

  it('reports a missing patcher binary as SIDECAR_FAILED', async () => {
    await build();
    await expect(
      verifyPatchOnCopy({ installDir: sc.installDir, patchFile: patch(), patcherBin: join(sc.root, 'nope') }),
    ).rejects.toMatchObject({ code: 'SIDECAR_FAILED' });
  });

  it('rejects a patch that changed after verification', async () => {
    await build();
    const v = await verify();
    await writeFile(patch(), 'changed');
    await expect(assertVerified(v, patch())).rejects.toThrow(/changed after/);
  });
});

// Os falsos binários abaixo são scripts (#!); o Windows não executa script sem shell, e o código chama sem shell de propósito.
// A lógica é a mesma nas duas plataformas e roda no job Linux; no Windows, o caminho real é coberto pelo e2e:windows.
describe.skipIf(process.platform === 'win32')('verifyPatchOnCopy with a misbehaving patcher', () => {
  async function wrapper(overrides: string): Promise<string> {
    const p = join(sc.root, 'wrapper.sh');
    await writeFile(p, `#!/bin/sh\ncase "$1" in\n${overrides}\n*) exec "${bin}" "$@";;\nesac\n`, { mode: 0o755 });
    return p;
  }
  const run = (patcherBin: string) => verifyPatchOnCopy({ installDir: sc.installDir, patchFile: patch(), patcherBin });

  it.each([
    ['status exits non-zero', 'status) echo boom; exit 1;;', /status exited 1/],
    ['status output is not parseable', 'status) echo "not json"; exit 0;;', /cleanly installed/],
    ['uninstall exits 30', 'uninstall) echo "{}"; exit 30;;', /uninstall exited 30/],
    ['uninstall leaves files behind', 'uninstall) exit 0;;', /differs from baseline|left behind/],
  ])('fails when %s', async (_name, script, message) => {
    await build();
    await expect(run(await wrapper(script))).rejects.toThrow(message);
  });
});
