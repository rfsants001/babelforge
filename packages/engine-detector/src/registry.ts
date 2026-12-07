import type { Evidence, EngineDetection, EngineDetector, EngineKind, GameInstall } from '@babelforge/contracts';

/** Confidence = sum of evidence weights, saturated at 1. */
export function scoreEvidences(evidences: readonly Evidence[]): number {
  const sum = evidences.reduce((acc, e) => acc + e.weight, 0);
  return Math.min(1, Math.max(0, Math.round(sum * 1e6) / 1e6));
}

/** Builds an EngineDetection whose confidence is always derived from the evidences. */
export function buildDetection(engine: EngineKind, evidences: Evidence[], version?: string): EngineDetection {
  const detection: EngineDetection = { engine, confidence: scoreEvidences(evidences), evidences };
  if (version !== undefined) detection.version = version;
  return detection;
}

export class EngineDetectorRegistry {
  private readonly detectors: EngineDetector[] = [];

  register(detector: EngineDetector): this {
    this.detectors.push(detector);
    return this;
  }

  list(): readonly EngineDetector[] {
    return this.detectors;
  }

  /**
   * Runs every detector, drops null results and detectors that throw, and returns
   * detections ordered by confidence (descending; ties keep registration order).
   */
  async detectAll(game: GameInstall): Promise<EngineDetection[]> {
    const results = await Promise.all(
      this.detectors.map(async (d, order) => {
        try {
          const det = await d.detect(game);
          return det ? { det, order } : null;
        } catch {
          return null;
        }
      }),
    );
    return results
      .filter((r): r is { det: EngineDetection; order: number } => r !== null)
      .sort((a, b) => b.det.confidence - a.det.confidence || a.order - b.order)
      .map((r) => r.det);
  }
}
