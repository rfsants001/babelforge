import { constants } from 'node:fs';
import { access, stat, statfs } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { failure } from './errors.js';

interface Requirement { dir: string; bytes: number }

async function inspectVolume(dir: string) {
  let path = resolve(dir);
  for (;;) {
    try {
      const info = await stat(path, { bigint: true });
      if (!info.isDirectory()) throw failure('STORAGE_DENIED', 'A folder is required');
      await access(path, constants.W_OK);
      const fs = await statfs(path, { bigint: true });
      return { volume: info.dev, free: fs.bavail * fs.bsize };
    } catch (err) {
      const parent = dirname(path);
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || parent === path) throw err;
      path = parent;
    }
  }
}

// A prediction, never a substitute for checking each write. Reserve the margin
// once per physical volume even when the profile, output and temp folder coincide.
export async function ensureCapacity(requests: readonly Requirement[], inspect = inspectVolume): Promise<void> {
  const volumes = new Map<bigint, { free: bigint; needed: bigint }>();
  for (const { dir, bytes } of requests) {
    const { volume, free } = await inspect(dir);
    const prior = volumes.get(volume);
    const needed = (prior?.needed ?? 0n) + BigInt(Math.ceil(bytes));
    volumes.set(volume, { free: prior && prior.free < free ? prior.free : free, needed });
  }
  for (const { free, needed } of volumes.values()) {
    if (free < needed + needed / 5n + 4_194_304n) throw failure('STORAGE_FULL', 'Insufficient space for staging and recovery');
  }
}
