import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import type { EngineDetector } from '@babelforge/contracts';
import { buildDetection } from './registry.js';

const exists = (p: string) => lstat(p).catch(() => undefined);
function detector(engine: 'rpgmaker-mv' | 'rpgmaker-mz', script: string, prefixes: string[]): EngineDetector {
  return {
    engine,
    async detect(game) {
      for (const prefix of prefixes) {
        const root = join(game.installDir, prefix);
        if (!(await exists(root))?.isDirectory()) continue;
        const [js, data] = await Promise.all([exists(join(root, 'js')), exists(join(root, 'data'))]);
        if (!js?.isDirectory() || !data?.isDirectory()) continue;
        const [core, database] = await Promise.all([exists(join(root, 'js', script)), exists(join(root, 'data/System.json'))]);
        if (core?.isFile() && database?.isFile()) {
          return buildDetection(engine, [
            { kind: 'file', path: prefix + 'js/' + script, weight: 0.65 },
            { kind: 'file', path: prefix + 'data/System.json', weight: 0.35 },
          ]);
        }
      }
      return null;
    },
  };
}

export const rpgMakerMvDetector = detector('rpgmaker-mv', 'rpg_core.js', ['www/', '']);
export const rpgMakerMzDetector = detector('rpgmaker-mz', 'rmmz_core.js', ['']);
