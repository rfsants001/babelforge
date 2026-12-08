import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildPatch, extractPatchPackage, generateVPatch, locateGenPat, readPatchPackage } from '../src/index.js';
import { writePackageBytes } from '../src/package.js';
import { META, makeScenario, type Scenario } from './helpers.js';

let sc: Scenario;
beforeEach(async () => {
  sc = await makeScenario();
});
afterEach(() => sc.cleanup());

const patch = () => join(sc.root, 'pt.bfpatch');
const enc = (s: string) => Buffer.from(s);

async function files() {
  await buildPatch({ installDir: sc.installDir, buildDir: sc.buildDir, outFile: patch(), meta: META });
  return (await readPatchPackage(patch())).files;
}

async function rewrite(mutate: (f: Map<string, Uint8Array>) => void) {
  const f = await files();
  mutate(f);
  await writeFile(patch(), writePackageBytes(f));
}

describe('.bfpatch container', () => {
  it('round-trips and extracts to a layout bf-patcher can use', async () => {
    const pkg = await readPatchPackage(patch().replace('pt', 'x')).catch(() => null);
    expect(pkg).toBeNull();
    await files();
    const out = join(sc.root, 'extracted');
    await extractPatchPackage(await readPatchPackage(patch()), out);
    expect((await readFile(join(out, 'manifest.json'), 'utf8')).startsWith('{')).toBe(true);
    expect((await readFile(join(out, 'payload/0001.pat'))).subarray(0, 4).toString()).toBe('VPAT');
  });

  it('rejects a zip-slip entry name', async () => {
    await rewrite((f) => f.set('../evil.txt', enc('x')));
    await expect(readPatchPackage(patch())).rejects.toThrow(/unsafe entry name/);
  });

  it('rejects a missing manifest, bad JSON, bad schema and a missing payload', async () => {
    await rewrite((f) => f.delete('manifest.json'));
    await expect(readPatchPackage(patch())).rejects.toThrow(/manifest.json missing/);
    await rewrite((f) => f.set('manifest.json', enc('{nope')));
    await expect(readPatchPackage(patch())).rejects.toThrow(/not valid JSON/);
    await rewrite((f) => f.set('manifest.json', enc('{"schemaVersion":1}')));
    await expect(readPatchPackage(patch())).rejects.toThrow(/manifest.json:/);
    await rewrite((f) => f.delete('payload/0001.pat'));
    await expect(readPatchPackage(patch())).rejects.toThrow(/payload missing/);
  });
});

describe('GenPat and build edge cases', () => {
  it('locates GenPat by explicit path and through PATH', async () => {
    const found = await locateGenPat();
    expect(await locateGenPat(found)).toBe(found);
    await expect(locateGenPat(join(sc.root, 'game'))).rejects.toThrow(/not found or not executable/);
  });

  // /bin/false e /bin/true não existem no Windows; o caminho real do GenPat é coberto pelos outros testes.
  it.skipIf(process.platform === 'win32')('reports GenPat failures as BUILD_FAILED', async () => {
    const empty = join(sc.root, 'empty.bin');
    await writeFile(empty, '');
    await expect(generateVPatch('/bin/false', empty, empty, join(sc.root, 'o.pat'))).rejects.toMatchObject({ code: 'BUILD_FAILED' });
    await expect(generateVPatch('/bin/true', empty, empty, join(sc.root, 'o.pat'))).rejects.toThrow(/no patch file/);
  });

  it('refuses symlinks in the build dir', async () => {
    await symlink(join(sc.installDir, 'FixtureGame.exe'), join(sc.buildDir, 'link.exe'));
    await expect(
      buildPatch({ installDir: sc.installDir, buildDir: sc.buildDir, outFile: patch(), meta: META }),
    ).rejects.toThrow(/symlink/);
  });

  it('treats a directory where the original has a file as a new path', async () => {
    await mkdir(join(sc.installDir, 'data/pt'), { recursive: true });
    await writeFile(join(sc.buildDir, 'data/pt'), 'file where the original has a dir');
    const r = await buildPatch({ installDir: sc.installDir, buildDir: sc.buildDir, outFile: patch(), meta: META });
    expect(r.counts.add).toBe(1);
  });
});
