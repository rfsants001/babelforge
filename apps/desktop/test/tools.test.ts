import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aliasProviders } from '../src/main/real-runtime.js';
import { packagedTools, shouldUseMockCore } from '../src/main/tools.js';

describe('packagedTools', () => {
  const res = join('/app', 'resources');
  const all = new Set([join(res, 'bin', 'bf-patcher.exe'), join(res, 'bin', 'bf-unity', 'bf-unity.exe'), join(res, 'bin', 'GenPat.exe'), join(res, 'bin', 'nsis', 'makensis.exe')]);

  it('points to resources/bin when packaged', () => {
    expect(packagedTools(res, true, (p) => all.has(p))).toEqual({
      patcherExe: join(res, 'bin', 'bf-patcher.exe'),
      patcherBin: join(res, 'bin', 'bf-patcher.exe'),
      unityBin: join(res, 'bin', 'bf-unity', 'bf-unity.exe'),
      genPat: join(res, 'bin', 'GenPat.exe'),
      makensis: join(res, 'bin', 'nsis', 'makensis.exe'),
    });
  });

  it('only returns tools that exist, and nothing in dev (resolveTools falls back to env/PATH)', () => {
    expect(packagedTools(res, true, (p) => p.endsWith('GenPat.exe'))).toEqual({ genPat: join(res, 'bin', 'GenPat.exe') });
    expect(packagedTools(res, false, () => true)).toEqual({});
    expect(packagedTools(undefined, true, () => true)).toEqual({});
  });
});

describe('mock core flag', () => {
  it('is honoured in dev and ignored in a packaged app', () => {
    expect(shouldUseMockCore({ BF_MOCK_CORE: '1' }, false)).toBe(true);
    expect(shouldUseMockCore({ BF_MOCK_CORE: '1' }, true)).toBe(false);
    expect(shouldUseMockCore({}, false)).toBe(false);
    expect(shouldUseMockCore({ BF_MOCK_CORE: '0' }, false)).toBe(false);
  });
});

describe('providers', () => {
  it('maps ollama and openai-compatible:* to the openai-compatible provider', () => {
    const f = aliasProviders((id) => (id === 'openai-compatible' ? ({ id } as never) : undefined));
    expect(f('ollama')).toBeDefined();
    expect(f('openai-compatible:lmstudio')).toBeDefined();
    expect(f('cli:claude-code')).toBeUndefined();
  });
});
