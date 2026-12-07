import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Evidence, EngineDetector } from '@babelforge/contracts';
import { buildDetection } from './registry.js';

export const FIXTURE_SIGNATURE_FILE = 'babelforge-fixture.json';

/** Detects the synthetic JSON fixture: `babelforge-fixture.json` with `engine: "fixture-json"`. */
export const fixtureJsonDetector: EngineDetector = {
  engine: 'fixture-json',
  async detect(game) {
    let raw: string;
    try {
      raw = await readFile(join(game.installDir, FIXTURE_SIGNATURE_FILE), 'utf8');
    } catch {
      return null;
    }
    const evidences: Evidence[] = [{ kind: 'file', path: FIXTURE_SIGNATURE_FILE, weight: 0.4 }];
    let version: string | undefined;
    try {
      const sig = JSON.parse(raw) as { engine?: unknown; version?: unknown };
      if (sig.engine !== 'fixture-json') return null;
      evidences.push({ kind: 'signature', path: FIXTURE_SIGNATURE_FILE, detail: 'engine: "fixture-json"', weight: 0.6 });
      if (typeof sig.version === 'string') version = sig.version;
    } catch {
      return null;
    }
    return buildDetection('fixture-json', evidences, version);
  },
};
