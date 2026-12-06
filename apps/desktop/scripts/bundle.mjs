// Empacota main e preload em CJS single-file (preload com sandbox:true não pode importar módulos locais).
import { build } from 'esbuild';
import { rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
await rm(`${root}dist/main`, { recursive: true, force: true });
await rm(`${root}dist/preload`, { recursive: true, force: true });

const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: true,
  external: ['electron'],
  logLevel: 'info',
};

await build({ ...common, entryPoints: [`${root}src/main/main.ts`], outfile: `${root}dist/main/main.cjs` });
await build({ ...common, entryPoints: [`${root}src/preload/preload.ts`], outfile: `${root}dist/preload/preload.cjs` });
