import { unreal2Detector, unreal3Detector } from './unreal-legacy.js';
import { rpgMakerMvDetector, rpgMakerMzDetector } from './rpgmaker.js';
import { renpyDetector } from './renpy.js';
import { EngineDetectorRegistry } from './registry.js';
import { fixtureJsonDetector } from './fixture-json.js';
import { unityIl2cppDetector } from './unity-il2cpp.js';

import { skyrimDetector } from './skyrim.js';
import { unityMonoDetector } from './unity-mono.js';

export { EngineDetectorRegistry, scoreEvidences, buildDetection } from './registry.js';
export { fixtureJsonDetector, FIXTURE_SIGNATURE_FILE } from './fixture-json.js';
export { stubProtectionDetector } from './protection.js';
export type { ProtectionDetector } from './protection.js';

/** Registry preloaded with the builtin detectors. */
export function createDefaultRegistry(): EngineDetectorRegistry {
  return new EngineDetectorRegistry().register(fixtureJsonDetector).register(unityIl2cppDetector).register(unityMonoDetector).register(skyrimDetector).register(renpyDetector).register(rpgMakerMzDetector).register(rpgMakerMvDetector)
    .register(unreal2Detector).register(unreal3Detector);
}
