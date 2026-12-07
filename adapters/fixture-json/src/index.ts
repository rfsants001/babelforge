import type {
  Adapter, AdapterManifest, ApplyResult, BuildResult, CompatibilityReport, ExtractedSegment, VerifyResult,
} from '@babelforge/contracts';
import { extractFromRoot, readSignature, SIGNATURE_FILE } from './extract.js';

export const manifest: AdapterManifest = {
  id: 'fixture-json',
  name: 'Fixture JSON',
  version: '0.1.0',
  engines: ['fixture-json'],
  stability: 'experimental',
  level: 'L1',
  formats: ['json'],
  patchStrategies: ['binary-diff'],
  license: 'MIT',
};

export class AdapterError extends Error {
  constructor(readonly code: 'SOURCE_HASH_MISMATCH' | 'BUILD_FAILED' | 'ENGINE_UNKNOWN', message: string) {
    super(message);
    this.name = 'AdapterError';
  }
}

export const fixtureJsonAdapter: Adapter = {
  manifest,

  async detect({ game }) {
    return (await readSignature(game.installDir)) ? 1 : 0;
  },

  async inspect(ctx): Promise<CompatibilityReport> {
    const sig = await readSignature(ctx.game.installDir);
    if (!sig) {
      return {
        gameId: ctx.game.id,
        adapterId: null,
        engine: { engine: 'unknown', confidence: 0, evidences: [] },
        protection: { encrypted: [], anticheat: [], signed: [], verdict: 'clear' },
        level: null,
        strategy: null,
        blockers: [{ code: 'ENGINE_UNKNOWN', message: `${SIGNATURE_FILE} not found or invalid` }],
        warnings: [],
      };
    }
    const segments = await extractFromRoot(ctx.game.installDir, sig);
    return {
      gameId: ctx.game.id,
      adapterId: manifest.id,
      engine: {
        engine: 'fixture-json',
        ...(sig.version !== undefined ? { version: sig.version } : {}),
        confidence: 1,
        evidences: [{ kind: 'signature', path: SIGNATURE_FILE, weight: 1 }],
      },
      protection: { encrypted: [], anticheat: [], signed: [], verdict: 'clear' },
      level: manifest.level,
      strategy: 'binary-diff',
      estimatedSegments: segments.length,
      estimatedChars: segments.reduce((n, s) => n + s.source.length, 0),
      blockers: [],
      warnings: [],
    };
  },

  async extract(ctx): Promise<ExtractedSegment[]> {
    const sig = await readSignature(ctx.game.installDir);
    if (!sig) throw new AdapterError('ENGINE_UNKNOWN', `${SIGNATURE_FILE} not found or invalid`);
    return extractFromRoot(ctx.game.installDir, sig);
  },

  async apply(): Promise<ApplyResult> {
    throw new Error('not implemented');
  },
  async build(): Promise<BuildResult> {
    throw new Error('not implemented');
  },
  async verify(): Promise<VerifyResult> {
    throw new Error('not implemented');
  },
};

export default fixtureJsonAdapter;
