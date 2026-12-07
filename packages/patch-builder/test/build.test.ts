import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PatchManifestSchema } from '@babelforge/contracts';
import { buildPatch, locateGenPat, readPatchPackage, PatchBuilderError } from '../src/index.js';
import { sha256 } from '../src/fs-util.js';
import { META, makeScenario, type Scenario } from './helpers.js';

let sc: Scenario;
beforeEach(async () => {
  sc = await makeScenario();
});
afterEach(() => sc.cleanup());

const out = () => join(sc.root, 'out/pt.bfpatch');
const opts = () => ({ installDir: sc.installDir, buildDir: sc.buildDir, outFile: out(), meta: META });

describe('buildPatch', () => {
  it('writes a schema-valid manifest with vpatch diffs for the modified files', async () => {
    const r = await buildPatch(opts());
    expect(r.counts).toEqual({ diff: 3, add: 0, unchanged: 0 });
    const pkg = await readPatchPackage(out());
    expect(PatchManifestSchema.safeParse(pkg.manifest).success).toBe(true);
    expect(pkg.manifest.operations.map((o) => o.path)).toEqual([
      'data/text/dialogue.json', 'data/text/items.json', 'data/text/ui.json',
    ]);
    for (const op of pkg.manifest.operations) {
      expect(op.op).toBe('diff');
      expect(op.payload).toMatch(/^payload\/\d{4}\.pat$/);
      const original = await readFile(join(sc.installDir, op.path));
      const built = await readFile(join(sc.buildDir, op.path));
      expect(op.sourceHash).toBe(sha256(original));
      expect(op.targetHash).toBe(sha256(built));
      expect(Buffer.from(pkg.files.get(op.payload)!).subarray(0, 4).toString()).toBe('VPAT');
    }
    expect(pkg.manifest.game.compatibleBuilds[0]).toMatchObject({
      storeBuildId: 'fixture-1',
      anchorFile: 'FixtureGame.exe',
      anchorHash: sha256(await readFile(join(sc.installDir, 'FixtureGame.exe'))),
    });
    expect(pkg.manifest.game.locate).toEqual([{ kind: 'manual' }]);
    expect([...pkg.files.keys()]).toEqual(
      expect.arrayContaining(['manifest.json', 'LICENSE-translation.txt', 'README.txt']),
    );
  });

  it('adds new files, ignores unchanged ones', async () => {
    await mkdir(join(sc.buildDir, 'data/pt-BR'), { recursive: true });
    await writeFile(join(sc.buildDir, 'data/pt-BR/extra.txt'), 'novo arquivo\n');
    await writeFile(join(sc.buildDir, 'FixtureGame.exe'), await readFile(join(sc.installDir, 'FixtureGame.exe')));
    const r = await buildPatch(opts());
    expect(r.counts).toEqual({ diff: 3, add: 1, unchanged: 1 });
    const pkg = await readPatchPackage(out());
    const add = pkg.manifest.operations.find((o) => o.op === 'add')!;
    expect(add).toMatchObject({ path: 'data/pt-BR/extra.txt', targetHash: sha256(Buffer.from('novo arquivo\n')) });
    expect(add.sourceHash).toBeUndefined();
    expect(pkg.manifest.operations.some((o) => o.path === 'FixtureGame.exe')).toBe(false);
  });

  it('never ships an original file of a modified target', async () => {
    await buildPatch(opts());
    const pkg = await readPatchPackage(out());
    const blobs = [...pkg.files.values()].map((b) => Buffer.from(b));
    for (const op of pkg.manifest.operations.filter((o) => o.op === 'diff')) {
      const original = await readFile(join(sc.installDir, op.path));
      for (const b of blobs) {
        expect(b.equals(original)).toBe(false);
        expect(b.includes(original)).toBe(false);
      }
    }
    // The raw archive bytes do not contain any original either (payloads are stored, not deflated).
    const archive = await readFile(out());
    for (const op of pkg.manifest.operations) {
      expect(archive.includes(await readFile(join(sc.installDir, op.path)))).toBe(false);
    }
  });

  it('is deterministic', async () => {
    const a = await buildPatch(opts());
    const b = await buildPatch({ ...opts(), outFile: join(sc.root, 'out/again.bfpatch') });
    expect(b.sha256).toBe(a.sha256);
  });

  it('fails clearly when GenPat is missing', async () => {
    await expect(buildPatch({ ...opts(), genPat: '/nonexistent/GenPat' })).rejects.toMatchObject({ code: 'BUILD_FAILED' });
    const saved = process.env.PATH;
    process.env.PATH = '/nonexistent';
    try {
      await expect(locateGenPat()).rejects.toThrow(/GenPat.*not found/);
    } finally {
      process.env.PATH = saved;
    }
  });

  it('rejects an identical build, a missing anchor and an invalid manifest', async () => {
    await expect(buildPatch({ ...opts(), buildDir: sc.installDir })).rejects.toThrow(/nothing to patch/);
    const meta = { ...META, game: { ...META.game, anchorFile: 'nope.exe' } };
    await expect(buildPatch({ ...opts(), meta })).rejects.toThrow(/anchor file not found/);
    await expect(buildPatch({ ...opts(), meta: { ...META, version: 'abc' } })).rejects.toThrow(/invalid manifest/);
    await expect(buildPatch({ ...opts(), meta: { ...META, game: { ...META.game, anchorFile: '../x' } } })).rejects.toBeInstanceOf(PatchBuilderError);
  });

  it('rejects path-unsafe build outputs through the manifest schema', async () => {
    await writeFile(join(sc.buildDir, 'data/COM1.txt'), 'x');
    await expect(buildPatch(opts())).rejects.toThrow(/invalid manifest/);
  });
});

describe('readPatchPackage', () => {
  it('rejects garbage and missing manifests', async () => {
    const bad = join(sc.root, 'bad.bfpatch');
    await writeFile(bad, 'not a zip');
    await expect(readPatchPackage(bad)).rejects.toMatchObject({ code: 'BUILD_FAILED' });
  });
});
