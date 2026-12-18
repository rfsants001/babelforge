// Empacota main e preload em CJS single-file (preload com sandbox:true não pode importar módulos locais).
import { build } from 'esbuild';
import { buildInfo } from '../../../scripts/build-info.mjs';
import { cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const repo = fileURLToPath(new URL('../../..', import.meta.url));
await rm(`${root}dist/main`, { recursive: true, force: true });
await rm(`${root}dist/preload`, { recursive: true, force: true });
for (const dir of ['migrations', 'templates', 'prompts']) await rm(`${root}dist/${dir}`, { recursive: true, force: true });

const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: true,
  external: ['electron'],
  logLevel: 'info',
};

// better-sqlite3 carrega um .node (N-API): fica fora do bundle e vai em node_modules (asarUnpack no electron-builder.yml).
// Os pacotes do core usam `new URL('../x', import.meta.url)` para ler assets: em CJS o import.meta.url vira o
// caminho do próprio bundle (dist/main/main.cjs), então os assets ficam em dist/migrations, dist/templates e dist/prompts.
await build({
  ...common,
  entryPoints: [`${root}src/main/main.ts`],
  outfile: `${root}dist/main/main.cjs`,
  external: ['electron', 'better-sqlite3'],
  define: {
    'import.meta.url': '__bfImportMetaUrl',
    __BF_BUILD__: JSON.stringify(buildInfo),
  },
  banner: { js: "const __bfImportMetaUrl = require('node:url').pathToFileURL(__filename).href;" },
});
await build({ ...common, entryPoints: [`${root}src/preload/preload.ts`], outfile: `${root}dist/preload/preload.cjs` });

const assets = {
  migrations: `${repo}packages/storage/migrations`,
  templates: `${repo}packages/installer-builder/templates`,
  prompts: `${repo}packages/provider-kit/prompts`,
};
for (const [name, from] of Object.entries(assets)) {
  await mkdir(`${root}dist/${name}`, { recursive: true });
  await cp(from, `${root}dist/${name}`, { recursive: true });
}
