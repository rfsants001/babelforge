import { EngineDetectorRegistry } from './registry.js';
import { fixtureJsonDetector } from './fixture-json.js';

export { EngineDetectorRegistry, scoreEvidences, buildDetection } from './registry.js';
export { fixtureJsonDetector, FIXTURE_SIGNATURE_FILE } from './fixture-json.js';
export { stubProtectionDetector } from './protection.js';
export type { ProtectionDetector } from './protection.js';

/** Registry preloaded with the builtin detectors. */
export function createDefaultRegistry(): EngineDetectorRegistry {
  return new EngineDetectorRegistry().register(fixtureJsonDetector);
}
