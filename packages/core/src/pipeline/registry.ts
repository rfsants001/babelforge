import type { Adapter, EngineDetection, GameInstall, Logger } from '@babelforge/contracts';

/** Adapters are injected, never imported: the core only knows this registry. */
export class AdapterRegistry {
  private readonly adapters = new Map<string, Adapter>();

  register(adapter: Adapter): this {
    this.adapters.set(adapter.manifest.id, adapter);
    return this;
  }

  get(id: string): Adapter | undefined {
    return this.adapters.get(id);
  }

  list(): Adapter[] {
    return [...this.adapters.values()];
  }

  /** Adapters that declare the detected engine, best `detect()` score first (score 0 is dropped). */
  async pick(game: GameInstall, detections: readonly EngineDetection[], log: Logger): Promise<Adapter | undefined> {
    const engines = new Set(detections.map((d) => d.engine));
    const scored = await Promise.all(
      this.list()
        .filter((a) => a.manifest.engines.some((e) => engines.has(e)))
        .map(async (adapter, order) => {
          try {
            return { adapter, order, score: await adapter.detect({ game, log }) };
          } catch {
            return { adapter, order, score: 0 };
          }
        }),
    );
    return scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score || a.order - b.order)[0]?.adapter;
  }
}

export function createAdapterRegistry(adapters: readonly Adapter[] = []): AdapterRegistry {
  const registry = new AdapterRegistry();
  for (const a of adapters) registry.register(a);
  return registry;
}
