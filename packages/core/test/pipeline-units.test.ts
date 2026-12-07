import { describe, expect, it } from 'vitest';
import type { Adapter, EngineDetection, GameInstall } from '@babelforge/contracts';
import { createAdapterRegistry, createMemoryStores, formatJobState, toBfError, toJobView } from '../src/index.js';

const game = { id: 'manual:x', store: 'manual', title: 'G', installDir: '/g', executables: [], detectedAt: '2026-01-01T00:00:00Z' } satisfies GameInstall;
const log = { debug() {}, info() {}, warn() {}, error() {} };
const detection = (engine: EngineDetection['engine']): EngineDetection => ({ engine, confidence: 1, evidences: [] });

function stub(id: string, engine: EngineDetection['engine'], score: number): Adapter {
  return {
    manifest: { id, name: id, version: '1.0.0', engines: [engine], stability: 'experimental', level: 'L1', formats: [], patchStrategies: [], license: 'MIT' },
    detect: async () => score,
  } as unknown as Adapter;
}

describe('AdapterRegistry.pick', () => {
  it('chooses by engine, then by best detect() score, dropping score 0', async () => {
    const reg = createAdapterRegistry([stub('a', 'godot', 0.4), stub('b', 'godot', 0.9), stub('c', 'renpy', 1), stub('z', 'godot', 0)]);
    expect((await reg.pick(game, [detection('godot')], log))?.manifest.id).toBe('b');
    expect(await reg.pick(game, [detection('unity-mono')], log)).toBeUndefined();
    expect(reg.get('c')?.manifest.engines).toEqual(['renpy']);
  });
});

describe('job state', () => {
  it('round-trips `<status>@<stage>` and the error JSON through the job store', () => {
    const { jobs } = createMemoryStores();
    jobs.create({ id: 'j1', projectId: '/p', kind: 'pipeline', state: formatJobState('running', 'extract'), startedAt: 't0' });
    jobs.updateState('j1', formatJobState('failed', 'translate'), { progress: 0.4, error: JSON.stringify({ code: 'PROVIDER_RATE_LIMIT', message: 'slow down' }) });
    const view = toJobView(jobs.get('j1')!);
    expect(view).toMatchObject({ status: 'failed', stage: 'translate', progress: 0.4, projectDir: '/p', error: { code: 'PROVIDER_RATE_LIMIT' } });
    expect(jobs.list('/other')).toHaveLength(0);
    expect(toJobView({ ...jobs.get('j1')!, state: 'garbage' })).toBeUndefined();
  });
});

describe('toBfError', () => {
  it('keeps a valid code, maps aborts, and falls back otherwise', () => {
    expect(toBfError(Object.assign(new Error('x'), { code: 'PATCH_TEST_FAILED' }), 'BUILD_FAILED').code).toBe('PATCH_TEST_FAILED');
    expect(toBfError(Object.assign(new Error('x'), { code: 'ENOENT' }), 'BUILD_FAILED').code).toBe('BUILD_FAILED');
    expect(toBfError(Object.assign(new Error('x'), { name: 'AbortError' }), 'BUILD_FAILED').code).toBe('CANCELLED');
    expect(toBfError('boom', 'INSTALLER_FAILED')).toEqual({ code: 'INSTALLER_FAILED', message: 'boom' });
  });
});
