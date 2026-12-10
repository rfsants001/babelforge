import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { EngineDetector } from '@babelforge/contracts';
import { buildDetection } from './registry.js';

export const unityMonoDetector: EngineDetector = {
  engine: 'unity-mono',
  async detect(game) {
    const root = await readdir(game.installDir, { withFileTypes: true });
    const files = new Map(root.filter((entry) => entry.isFile()).map((entry) => [entry.name.toLowerCase(), entry.name]));
    const player = files.get('unityplayer.dll');
    if (!player || files.has('gameassembly.dll')) return null;

    for (const dir of root) {
      const name = dir.name.toLowerCase();
      const exe = name.endsWith('_data') ? files.get(name.slice(0, -5) + '.exe') : undefined;
      if (!dir.isDirectory() || !exe) continue;

      const dataPath = join(game.installDir, dir.name);
      const data = await readdir(dataPath, { withFileTypes: true }).catch(() => []);
      const manager = data.find((entry) => entry.isFile() && entry.name.toLowerCase() === 'globalgamemanagers');
      const managed = data.find((entry) => entry.isDirectory() && entry.name.toLowerCase() === 'managed');
      if (!manager || !managed) continue;

      const assemblies = await readdir(join(dataPath, managed.name), { withFileTypes: true }).catch(() => []);
      const assembly = assemblies.find((entry) => entry.isFile() && entry.name.toLowerCase() === 'assembly-csharp.dll');
      if (!assembly) continue;

      return buildDetection('unity-mono', [
        { kind: 'file', path: player, weight: 0.3 },
        { kind: 'file', path: exe, weight: 0.2 },
        { kind: 'file', path: dir.name + '/' + manager.name, weight: 0.2 },
        { kind: 'file', path: dir.name + '/' + managed.name + '/' + assembly.name, weight: 0.3 },
      ]);
    }
    return null;
  },
};
