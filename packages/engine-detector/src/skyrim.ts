import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { EngineDetector } from '@babelforge/contracts';
import { buildDetection } from './registry.js';

/** Recognizes Skyrim Classic, Special Edition and VR, including renamed installation folders. */
export const skyrimDetector: EngineDetector = {
  engine: 'creation',
  async detect(game) {
    const root = await readdir(game.installDir, { withFileTypes: true });
    const exe = root.find((entry) => entry.isFile() && ['tesv.exe', 'skyrimse.exe', 'skyrimvr.exe'].includes(entry.name.toLowerCase()));
    const data = root.find((entry) => entry.isDirectory() && entry.name.toLowerCase() === 'data');
    if (!exe || !data) return null;

    const assets = await readdir(join(game.installDir, data.name), { withFileTypes: true });
    const master = assets.find((entry) => entry.isFile() && entry.name.toLowerCase() === 'skyrim.esm');
    if (!master) return null;
    return buildDetection('creation', [
      { kind: 'file', path: exe.name, weight: 0.5 },
      { kind: 'file', path: data.name + '/' + master.name, weight: 0.5 },
    ]);
  },
};
