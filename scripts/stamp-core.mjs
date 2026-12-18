import { writeFileSync } from 'node:fs';
import { buildInfo } from './build-info.mjs';

writeFileSync(new URL('../packages/core/dist/pipeline/build.json', import.meta.url), JSON.stringify(buildInfo));
