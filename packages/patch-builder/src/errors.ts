import type { BfErrorCode } from '@babelforge/contracts';

export class PatchBuilderError extends Error {
  constructor(readonly code: BfErrorCode, message: string) {
    super(message);
    this.name = 'PatchBuilderError';
  }
}
