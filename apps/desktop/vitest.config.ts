import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@babelforge/core': fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)),
      '@babelforge/runtime': fileURLToPath(new URL('../../packages/runtime/src/index.ts', import.meta.url)),
      '@babelforge/translation-engine': fileURLToPath(new URL('../../packages/translation-engine/src/index.ts', import.meta.url)),
      '@babelforge/storage': fileURLToPath(new URL('../../packages/storage/src/index.ts', import.meta.url)),
      '@babelforge/workspace': fileURLToPath(new URL('../../packages/workspace/src/index.ts', import.meta.url)),
      '@babelforge/validation': fileURLToPath(new URL('../../packages/validation/src/index.ts', import.meta.url)),
      '@babelforge/contracts': fileURLToPath(new URL('../../packages/contracts/src/index.ts', import.meta.url)),
    },
  },
  test: {
    name: 'desktop',
    environment: 'node',
    include: ['test/**/*.test.ts'],
    passWithNoTests: false,
  },
});
