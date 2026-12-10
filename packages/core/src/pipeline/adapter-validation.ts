import type { Adapter, ValidationContext } from '@babelforge/contracts';

export function withAdapterValidation(context: ValidationContext, adapter?: Adapter): ValidationContext {
  if (!adapter) return context;
  const encoding = adapter.manifest.targetEncoding;
  return {
    ...context,
    ...(encoding ? { targetEncoding: encoding } : {}),
    ...(adapter.prepareExportTarget ? { prepareExportTarget: adapter.prepareExportTarget.bind(adapter) } : {}),
  };
}
