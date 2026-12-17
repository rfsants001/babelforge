import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { legacyUnrealLayout, legacyUnrealMarkers, type EngineDetector } from '@babelforge/contracts';
import { buildDetection } from './registry.js';

/** Walk literal components, preserving on-disk case and never following links. */
async function marker(root: string, path: string, file = false): Promise<string | undefined> {
  const parts = path.split('/');
  const found: string[] = [];
  for (const part of parts) {
    const entries = await readdir(join(root, ...found), { withFileTypes: true });
    const last = found.length === parts.length - 1;
    const entry = entries.find(e => e.name.toLowerCase() === part.toLowerCase() && (last && file ? e.isFile() : e.isDirectory()));
    if (!entry) return;
    found.push(entry.name);
  }
  return found.join('/');
}

function detector(engine: 'unreal-2' | 'unreal-3'): EngineDetector {
  return {
    engine,
    async detect(game) {
      const layout = legacyUnrealLayout(game.executables);
      if (!layout || layout.engine !== engine) return null;
      const root = game.installDir;
      const { executable, title } = layout;
      if (basename(root).toLowerCase() === 'mp') return null;
      const roots = engine === 'unreal-3' ? await readdir(root) : [];
      for (const group of legacyUnrealMarkers(layout, roots)) {
        const paths = await Promise.all(group.map(m => marker(root, m.path, m.kind === 'file')));
        if (paths.some(path => !path)) continue;
        return buildDetection(engine, [
          { kind: 'file', path: executable, weight: title ? 0.65 : 0.45 },
          ...group.map(({ kind }, i) => ({ kind, path: paths[i]!, weight: 0.35 / group.length })),
        ]);
      }
      return null;
    },
  };
}

export const unreal2Detector = detector('unreal-2');
export const unreal3Detector = detector('unreal-3');
