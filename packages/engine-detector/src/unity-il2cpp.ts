import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { EngineDetector } from '@babelforge/contracts';
import { buildDetection } from './registry.js';

/** Windows Unity IL2CPP layout. Detection uses directory entries only. */
export const unityIl2cppDetector: EngineDetector = {
  engine: 'unity-il2cpp',
  async detect(game) {
    const root = await readdir(game.installDir, { withFileTypes: true });
    const files = new Map(root.filter((entry) => entry.isFile()).map((entry) => [entry.name.toLowerCase(), entry.name]));
    const player = files.get('unityplayer.dll');
    const assembly = files.get('gameassembly.dll');
    if (!player || !assembly) return null;

    for (const dir of root) {
      const name = dir.name.toLowerCase();
      if (!dir.isDirectory() || !name.endsWith('_data') || !files.has(name.slice(0, -5) + '.exe')) continue;

      const data = await readdir(join(game.installDir, dir.name), { withFileTypes: true }).catch(() => []);
      const manager = data.find((entry) => entry.isFile() && entry.name.toLowerCase() === 'globalgamemanagers');
      const il2cpp = data.find((entry) => entry.isDirectory() && entry.name.toLowerCase() === 'il2cpp_data');
      if (!manager || !il2cpp) continue;
      return buildDetection('unity-il2cpp', [
        { kind: 'file', path: player, weight: 0.3 },
        { kind: 'file', path: assembly, weight: 0.3 },
        { kind: 'file', path: dir.name + '/' + manager.name, weight: 0.2 },
        { kind: 'dir', path: dir.name + '/' + il2cpp.name, weight: 0.2 },
      ]);
    }
    return null;
  },
};
