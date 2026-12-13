import { installedPatchBaseline } from '@babelforge/adapter-kit';
import type {
  Adapter, AdapterManifest, CompatibilityReport, ExtractedSegment,
} from '@babelforge/contracts';
import { extractFromRoot, readSignature, SIGNATURE_FILE } from './extract.js';
import { AdapterError, applySegments, buildFromApplied, requireSignature, verifyBuild } from './patch.js';

export { AdapterError };

export const manifest: AdapterManifest = {
  id: 'fixture-json',
  name: 'Fixture JSON',
  version: '0.1.0',
  engines: ['fixture-json'],
  stability: 'experimental',
  level: 'L2',
  formats: ['json'],
  targetEncoding: 'utf-8',
  patchStrategies: ['binary-diff'],
  license: 'MIT',
};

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
    const original = ctx.project.id ? await installedPatchBaseline(ctx.game.installDir, ctx.project.id) : undefined;
    const segments = await extractFromRoot(ctx.game.installDir, sig, original);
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
    const sig = await requireSignature(ctx.game.installDir);
    const original = ctx.project.id ? await installedPatchBaseline(ctx.game.installDir, ctx.project.id) : undefined;
    return extractFromRoot(ctx.game.installDir, sig, original);
  },

  apply: applySegments,
  build: buildFromApplied,
  verify: verifyBuild,
};

export default fixtureJsonAdapter;
