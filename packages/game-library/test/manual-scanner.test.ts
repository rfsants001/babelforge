import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GameIdSchema, GameInstallSchema } from '@babelforge/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createManualScanner } from '../src/index.js';

const FIXED = new Date('2026-12-06T12:00:00.000Z');

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'bf-manual-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function touch(file: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '');
}

describe('ManualScanner.add', () => {
  it('builds a GameInstall with a manual id derived from the normalized path', async () => {
    const dir = path.join(root, 'Dark Quest');
    await mkdir(dir);
    const scanner = createManualScanner({ now: () => FIXED });

    const res = await scanner.add(dir);

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const real = await realpath(dir);
    const game = GameInstallSchema.parse(res.value);
    expect(game.id).toBe(`manual:${createHash('sha256').update(real).digest('hex')}`);
    expect(GameIdSchema.safeParse(game.id).success).toBe(true);
    expect(game).toMatchObject({
      store: 'manual',
      title: 'Dark Quest',
      installDir: real,
      detectedAt: '2026-12-06T12:00:00.000Z',
    });
  });

  it('returns the same id for the same folder added twice', async () => {
    const dir = path.join(root, 'game');
    await mkdir(dir);
    const scanner = createManualScanner();
    const a = await scanner.add(dir);
    const b = await scanner.add(dir + path.sep);
    expect(a.ok && b.ok && a.value.id === b.value.id).toBe(true);
  });

  it('lists .exe files relative to the install dir, case-insensitively, campaign first and the rest sorted', async () => {
    const dir = path.join(root, 'game');
    await touch(path.join(dir, 'Game.EXE'));
    await touch(path.join(dir, 'SP', 'Builds', 'Binaries', 'BioShock2.exe'));
    await touch(path.join(dir, 'launcher.exe'));
    await touch(path.join(dir, 'bin', 'x64', 'deep.exe'));
    await touch(path.join(dir, 'bin', 'tool.exe'));
    await touch(path.join(dir, 'readme.txt'));
    await touch(path.join(dir, 'a', 'b', 'c', 'd', 'too-deep.exe'));

    const res = await createManualScanner().add(dir);

    // root files and up to 3 subfolder levels; a/b/c/d (4 levels) is excluded
    expect(res.ok && res.value.executables).toEqual([
      'SP/Builds/Binaries/BioShock2.exe',
      'Game.EXE',
      'bin/tool.exe',
      'bin/x64/deep.exe',
      'launcher.exe',
    ]);
  });

  it('does not list executables reached through a symlink', async () => {
    const dir = path.join(root, 'game');
    const outside = path.join(root, 'outside');
    await mkdir(dir);
    await touch(path.join(outside, 'evil.exe'));
    await symlink(outside, path.join(dir, 'link'), 'junction');

    const res = await createManualScanner().add(dir);

    expect(res.ok && res.value.executables).toEqual([]);
  });

  it('rejects a missing folder with GAME_NOT_FOUND', async () => {
    const res = await createManualScanner().add(path.join(root, 'nope'));
    expect(res).toMatchObject({ ok: false, error: { code: 'GAME_NOT_FOUND' } });
  });

  it('rejects a regular file', async () => {
    const file = path.join(root, 'file.exe');
    await touch(file);
    const res = await createManualScanner().add(file);
    expect(res).toMatchObject({ ok: false, error: { code: 'GAME_NOT_FOUND' } });
  });

  it('rejects relative paths', async () => {
    const res = await createManualScanner().add('relative/dir');
    expect(res.ok).toBe(false);
  });

  it('reports isAvailable and an empty scan', async () => {
    const scanner = createManualScanner();
    expect(scanner.store).toBe('manual');
    expect(await scanner.isAvailable()).toBe(true);
    expect(await scanner.scan()).toEqual([]);
  });
});
