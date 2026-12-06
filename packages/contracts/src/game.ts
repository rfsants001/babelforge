import { z } from 'zod';
import { GameIdSchema, IsoDateTimeSchema } from './base.js';

export const StoreSchema = z.enum(['steam', 'epic', 'gog', 'xbox', 'manual']);
export type Store = z.infer<typeof StoreSchema>;

export const GameInstallSchema = z.object({
  id: GameIdSchema,
  store: StoreSchema,
  title: z.string().min(1),
  installDir: z.string().min(1), // absolute
  executables: z.array(z.string()), // relative to installDir
  storeBuildId: z.string().optional(),
  sizeBytes: z.number().int().nonnegative().optional(),
  detectedAt: IsoDateTimeSchema,
});
export type GameInstall = z.infer<typeof GameInstallSchema>;

export interface StoreScanner {
  readonly store: Store;
  isAvailable(): Promise<boolean>;
  scan(signal?: AbortSignal): Promise<GameInstall[]>;
}
