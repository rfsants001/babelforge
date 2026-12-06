import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PathGuard, isInside } from '../src/index.js';

let base: string;
let root: string;
let outside: string;

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), 'bf-guard-'));
  root = path.join(base, 'game');
  outside = path.join(base, 'outside');
  await mkdir(path.join(root, 'data'), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(root, 'data', 'save.json'), '{}');
  await writeFile(path.join(outside, 'secret.txt'), 'x');
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe('PathGuard.isInside', () => {
  it('accepts the root and paths inside it', async () => {
    expect(await isInside(root, root)).toBe(true);
    expect(await isInside(root, path.join(root, 'data', 'save.json'))).toBe(true);
    expect(await PathGuard.isInside(root, path.join(root, 'data'))).toBe(true);
  });

  it('rejects sibling and parent paths, including ".." tricks', async () => {
    expect(await isInside(root, outside)).toBe(false);
    expect(await isInside(root, path.join(root, '..', 'outside', 'secret.txt'))).toBe(false);
    expect(await isInside(root, base)).toBe(false);
  });

  it('rejects a name that merely starts with the root name', async () => {
    const sibling = path.join(base, 'game-evil');
    await mkdir(sibling);
    expect(await isInside(root, sibling)).toBe(false);
  });

  it('rejects a file symlink inside root that points outside', async () => {
    const link = path.join(root, 'link.txt');
    await symlink(path.join(outside, 'secret.txt'), link, 'file');
    expect(await isInside(root, link)).toBe(false);
  });

  it('rejects a directory symlink inside root that points outside', async () => {
    const link = path.join(root, 'escape');
    await symlink(outside, link, 'junction');
    expect(await isInside(root, path.join(link, 'secret.txt'))).toBe(false);
    expect(await isInside(root, link)).toBe(false);
  });

  it('accepts a symlink inside root that points to another place inside root', async () => {
    const link = path.join(root, 'alias');
    await symlink(path.join(root, 'data'), link, 'junction');
    expect(await isInside(root, link)).toBe(true);
  });

  it('rejects a root that is itself reached through a symlink pointing outside', async () => {
    const alias = path.join(base, 'alias-root');
    await symlink(outside, alias, 'junction');
    expect(await isInside(alias, path.join(outside, 'secret.txt'))).toBe(true);
    expect(await isInside(alias, path.join(root, 'data', 'save.json'))).toBe(false);
  });

  it('returns false for paths that do not exist', async () => {
    expect(await isInside(root, path.join(root, 'missing.bin'))).toBe(false);
    expect(await isInside(path.join(base, 'missing-root'), root)).toBe(false);
  });
});
