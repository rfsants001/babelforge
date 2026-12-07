import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSegment } from '@babelforge/adapter-kit';
import type { AdapterContext } from '@babelforge/contracts';
import { fixtureJsonAdapter as adapter } from '@babelforge/adapter-fixture-json';
import type { PatchMeta } from '../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
export const FIXTURE_GAME = join(here, '../../../fixtures/fixture-game-json/game');
const SIDECARS = join(here, '../../../sidecars');

export const PATCHER_BIN = join(SIDECARS, 'target/debug/bf-patcher');

/** Builds the native (Linux) bf-patcher once; a no-op when already up to date. */
export function ensurePatcher(): string {
  if (!existsSync(PATCHER_BIN)) {
    execFileSync('cargo', ['build', '-p', 'bf-patcher'], { cwd: SIDECARS, stdio: 'ignore' });
  }
  return PATCHER_BIN;
}

export const META: PatchMeta = {
  patchId: '01HZY3K8Q4N5P6R7S8T9V0W1X2',
  name: 'Tradução PT-BR — Fixture Game',
  version: '1.0.0',
  game: { title: 'Fixture Game', stores: [{ store: 'manual' }], gameBuildId: 'fixture-1', anchorFile: 'FixtureGame.exe' },
  language: { source: 'en', target: 'pt-BR' },
  authors: ['tester'],
  translationLicense: 'CC-BY-4.0',
  generator: { name: 'babelforge', version: '0.1.0', adapterId: 'fixture-json', adapterVersion: '0.1.0' },
  disclaimer: 'Jogo e marcas pertencem aos respectivos donos.',
  createdAt: '2026-12-07T12:00:00Z',
};

export interface Scenario {
  root: string;
  installDir: string;
  buildDir: string;
  cleanup(): Promise<void>;
}

/** Copies the real fixture game, translates it with the real adapter and returns install + build dirs. */
export async function makeScenario(): Promise<Scenario> {
  const root = await mkdtemp(join(tmpdir(), 'bf-pb-'));
  const installDir = join(root, 'game');
  const workDir = join(root, 'work');
  await cp(FIXTURE_GAME, installDir, { recursive: true });
  const noop = () => {};
  const ctx: AdapterContext = {
    game: { id: 'manual:fx', store: 'manual', title: 'F', installDir, executables: [], detectedAt: new Date().toISOString() },
    project: {} as AdapterContext['project'],
    workDir,
    log: { debug: noop, info: noop, warn: noop, error: noop },
    signal: new AbortController().signal,
  };
  const segments = (await adapter.extract(ctx)).map((e) => ({ ...buildSegment(e), target: `PT:${e.source}`, status: 'translated' as const }));
  await adapter.apply(ctx, segments);
  await adapter.build(ctx);
  return { root, installDir, buildDir: join(workDir, 'build'), cleanup: () => rm(root, { recursive: true, force: true }) };
}
