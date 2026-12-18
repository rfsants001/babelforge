import { defineConfig } from 'vitest/config';

// Gates de cobertura (80%) só para os pacotes núcleo. Globs sem arquivos
// correspondentes não falham o run, então pacotes ainda inexistentes são seguros.
const gate = { lines: 80, functions: 80, branches: 80, statements: 80 };

export default defineConfig({
  test: {
    passWithNoTests: false,
    projects: ['packages/*', 'adapters/*', 'providers/*', 'apps/*', 'fixtures/*', 'scripts'],
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**', 'adapters/*/src/**', 'providers/*/src/**', 'apps/*/src/**'],
      thresholds: {
        'packages/core/src/**': { lines: 70, branches: 55 },
        'packages/contracts/src/**': gate,
        'packages/workspace/src/**': gate,
        'packages/validation/src/**': gate,
        'packages/patch-builder/src/**': gate,
      },
    },
  },
});
