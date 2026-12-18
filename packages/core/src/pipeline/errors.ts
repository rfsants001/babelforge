import { storageError, BfErrorCodeSchema, type BfError, type BfErrorCode } from '@babelforge/contracts';

/** Internal control flow only: `createPipeline` converts it to `Result`, it never leaves the core. */
export class PipelineFailure extends Error {
  constructor(readonly error: BfError) {
    super(error.message);
    this.name = 'PipelineFailure';
  }
}

export function failure(code: BfErrorCode, message: string, hint?: string): PipelineFailure {
  return new PipelineFailure({ code, message, ...(hint !== undefined ? { hint } : {}) });
}

/** Maps anything thrown by a builder/adapter to a BfError; errors carrying a valid `code` keep it. */
export function toBfError(e: unknown, fallback: BfErrorCode): BfError {
  if (e instanceof PipelineFailure) return e.error;
  const storage = storageError(e);
  if (storage) return storage;
  if (e instanceof Error) {
    if (e.name === 'AbortError') return { code: 'CANCELLED', message: 'cancelado' };
    const code = BfErrorCodeSchema.safeParse((e as { code?: unknown }).code);
    return { code: code.success ? code.data : fallback, message: e.message };
  }
  return { code: fallback, message: String(e) };
}
