import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

// Smoke E2E no app Electron real (requer `pnpm --filter @babelforge/desktop build`).
// Fica fora do `pnpm test` padrão: o vitest do desktop só enxerga test/**.
export default defineConfig({
  testDir: 'e2e',
  outputDir: join(tmpdir(), 'bf-e2e-results'),
  testMatch: '*.spec.ts',
  timeout: 180_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
});
