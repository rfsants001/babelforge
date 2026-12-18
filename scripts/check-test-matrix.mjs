import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

// A project glob can silently stop selecting a package after a rename.
const required = [
  'apps/cli/test/bf', 'apps/desktop/test/real-core', 'apps/desktop/test/retro',
  'packages/core/test/release-safety', 'packages/storage/test/storage',
  'packages/runtime/test/pipeline', 'packages/runtime/test/profile-upgrade', 'packages/workspace/test/store',
  'packages/translation-engine/test/job', 'packages/patch-builder/test/verify',
  'adapters/unity/test/contract', 'adapters/skyrim/test/tables', 'adapters/skyrim/test/menu',
  'adapters/renpy/test/renpy', 'adapters/rpgmaker/test/rpgmaker',
  ...['legacy', 'binary', 'fonts', 'gui'].map(name => 'adapters/unreal-legacy/test/' + name),
];
const files = execFileSync(process.execPath, [resolve('node_modules/vitest/vitest.mjs'), 'list', '--filesOnly'], {
  encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' },
}).replaceAll('\\', '/').split(/\r?\n/);
const missing = required.filter(path => !files.some(line => line.trimEnd().endsWith(path + '.test.ts')));
if (missing.length) throw new Error('Missing mandatory test suites: ' + missing.join(', '));
console.log('Required test suites selected:', required.length);
