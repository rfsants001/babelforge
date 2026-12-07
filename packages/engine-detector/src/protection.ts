import type { GameInstall, ProtectionReport } from '@babelforge/contracts';

export interface ProtectionDetector {
  detect(game: GameInstall): Promise<ProtectionReport>;
}

/** Placeholder until real detection lands (M3): always reports no protection. */
export const stubProtectionDetector: ProtectionDetector = {
  async detect() {
    return { encrypted: [], anticheat: [], signed: [], verdict: 'clear' };
  },
};
