import {
  ownedCache,
  createCheckpointsRepo,
  projectMeter,
  type Db,
} from '@babelforge/storage';
import type { TranslationStores } from './stores.js';

/** The only file in the engine allowed to import @babelforge/storage: wires SQLite repos to the store interfaces. */
export function createStorageStores(db: Db): TranslationStores {
  const cache = ownedCache(db);
  return {
    transaction: (work) => db.transaction(work)(),
    checkpoints: createCheckpointsRepo(db),
    cache,
    usage: projectMeter(db),
  };
}
