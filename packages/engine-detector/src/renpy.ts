import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { EngineDetector } from '@babelforge/contracts';
import { buildDetection } from './registry.js';

/** Detect independently from support. Neither game scripts nor engine binaries are executed. */
export const renpyDetector: EngineDetector = {
  engine: 'renpy',
  async detect(game) {
    const paths = ['renpy', 'game'];
    const dirs = await Promise.all(paths.map((path) => lstat(join(game.installDir, path)).catch(() => undefined)));
    if (!dirs.every((dir) => dir?.isDirectory())) return null;
    const bootstrap = join('renpy', 'bootstrap.py');
    const file = await lstat(join(game.installDir, bootstrap)).catch(() => undefined);
    if (!file?.isFile()) return null;
    return buildDetection('renpy', [
      { kind: 'dir', path: 'game', weight: 0.25 },
      { kind: 'file', path: 'renpy/bootstrap.py', weight: 0.7 },
    ]);
  },
};
