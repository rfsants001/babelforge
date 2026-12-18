import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProviderConfig } from '@babelforge/runtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiSettings, SettingsError, type SecretsLike } from '../src/main/ai-settings.js';

import { findWindowsClaude, findWindowsCodex } from '../src/main/windows-codex.js';

let root: string;
let n = 0;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'bf-ai-'));
});
afterAll(() => rm(root, { recursive: true, force: true }));

function fakeSecrets(available = true): SecretsLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    isAvailable: async () => available,
    get: async (k) => data.get(k),
    has: async (k) => data.has(k),
    set: async (k, v) => {
      if (!available) throw new Error('no vault');
      data.set(k, v);
    },
    delete: async (k) => {
      data.delete(k);
    },
  };
}

function setup(opts: { env?: NodeJS.ProcessEnv; available?: boolean; fetch?: typeof fetch } = {}) {
  const dataDir = join(root, `case-${n++}`);
  const secrets = fakeSecrets(opts.available ?? true);
  const changes: ProviderConfig[] = [];
  const ai = new AiSettings({
    dataDir,
    secrets,
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
    onChange: (c) => changes.push(c),
  });
  return { ai, secrets, changes, dataDir };
}

describe('AiSettings', () => {
  it('starts empty: no server, CLI agents offered, nothing chosen', async () => {
    const { ai } = setup();
    expect(await ai.view()).toEqual({
      endpoint: null,
      defaultProvider: null,
      providers: [
        { id: 'openai-compatible', kind: 'endpoint', configured: false },
        { id: 'claude-code', kind: 'cli-agent', configured: true },
        { id: 'codex', kind: 'cli-agent', configured: true },
      ],
      canStoreSecrets: true,
    });
    expect(await ai.defaultProvider()).toBeNull();
    expect((await ai.providerConfig()).cliAgents?.codex?.scratchRoot).toMatch(/agent-temp$/);
  });

  it('falls back to BF_OPENAI_* while nothing was saved', async () => {
    const { ai } = setup({ env: { BF_OPENAI_MODEL: 'qwen2.5:7b' } });
    expect((await ai.view()).endpoint).toEqual({ baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b', hasApiKey: false, local: true });
    expect(await ai.defaultProvider()).toBe('openai-compatible');
  });

  it('saves server + key: key goes only to the vault, never to the file or the view; onChange gets the config', async () => {
    const { ai, secrets, changes, dataDir } = setup();
    const view = await ai.save({ endpoint: { baseUrl: 'https://api.example.com/v1/', model: 'gpt-x', apiKey: 'sk-secret' }, defaultProvider: 'openai-compatible' });
    expect(view.endpoint).toEqual({ baseUrl: 'https://api.example.com/v1', model: 'gpt-x', hasApiKey: true, local: false });
    expect(view.defaultProvider).toBe('openai-compatible');
    expect(JSON.stringify(view)).not.toContain('sk-secret');
    const file = await readFile(join(dataDir, 'ai-settings.json'), 'utf8');
    expect(file).not.toContain('sk-secret');
    expect([...secrets.data.values()]).toEqual(['sk-secret']);
    expect(JSON.stringify(view)).not.toContain('keyRef');
    expect(changes.at(-1)).toMatchObject({ openaiCompatible: { baseUrl: 'https://api.example.com/v1', model: 'gpt-x', timeoutMs: 120_000, apiKey: 'sk-secret' } });

    // persistiu: uma instância nova lê o mesmo arquivo
    const again = new AiSettings({ dataDir, secrets });
    expect((await again.view()).endpoint?.model).toBe('gpt-x');
  });

  it('changing the server URL without a new key drops the old key; clearApiKey drops it too', async () => {
    const { ai, secrets } = setup();
    await ai.save({ endpoint: { baseUrl: 'https://a.example/v1', model: 'm', apiKey: 'k1' } });
    await ai.save({ endpoint: { baseUrl: 'https://a.example/v1', model: 'm2' } });
    expect((await ai.providerConfig()).openaiCompatible?.apiKey).toBe('k1');
    await ai.save({ endpoint: { baseUrl: 'https://b.example/v1', model: 'm2' } });
    expect(secrets.data.size).toBe(0);
    await ai.save({ endpoint: { baseUrl: 'https://b.example/v1', model: 'm2', apiKey: 'k2' } });
    await ai.save({ endpoint: { baseUrl: 'https://b.example/v1', model: 'm2', clearApiKey: true } });
    expect(secrets.data.size).toBe(0);
  });

  it('retains the original server and key if saving a replacement fails', async () => {
    const { ai, secrets, dataDir } = setup();
    await ai.save({ endpoint: { baseUrl: 'https://old.example/v1', model: 'm', apiKey: 'old-key' } });
    const temporaryFile = ['ai-settings.json', process.pid, 'tmp'].join('.');
    await mkdir(join(dataDir, temporaryFile));
    await expect(ai.save({ endpoint: { baseUrl: 'https://new.example/v1', model: 'm', apiKey: 'new-key' } })).rejects.toThrow();
    const reopened = new AiSettings({ dataDir, secrets });
    expect((await reopened.providerConfig()).openaiCompatible).toMatchObject({ baseUrl: 'https://old.example/v1', apiKey: 'old-key' });
    expect([...secrets.data.values()]).toEqual(['old-key']);
  });

  it('preserves a legacy key when editing its model and removes it when switching endpoints', async () => {
    const { ai, secrets, dataDir } = setup();
    await mkdir(dataDir);
    await writeFile(join(dataDir, 'ai-settings.json'), JSON.stringify({
      version: 1, defaultProvider: 'openai-compatible', endpoint: { baseUrl: 'https://old.example/v1', model: 'm' },
    }));
    await secrets.set('openai-compatible', 'legacy');
    await ai.save({ endpoint: { baseUrl: 'https://old.example/v1', model: 'm2' } });
    expect((await ai.providerConfig()).openaiCompatible?.apiKey).toBe('legacy');
    await ai.save({ endpoint: { baseUrl: 'https://new.example/v1', model: 'm2' } });
    expect((await ai.providerConfig()).openaiCompatible?.apiKey).toBeUndefined();
    expect(secrets.data.size).toBe(0);
  });

  it('does not clear the key when the combined settings request is invalid', async () => {
    const { ai, secrets } = setup();
    await ai.save({ endpoint: { baseUrl: 'https://old.example/v1', model: 'm', apiKey: 'old-key' } });
    await expect(ai.save({ endpoint: null, defaultProvider: 'openai-compatible' })).rejects.toBeInstanceOf(SettingsError);
    expect((await ai.providerConfig()).openaiCompatible?.apiKey).toBe('old-key');
    expect(secrets.data.size).toBe(1);
  });

  it('endpoint null forgets the server, its key and the default that pointed to it', async () => {
    const { ai, secrets } = setup();
    await ai.save({ endpoint: { baseUrl: 'http://localhost:11434/v1', model: 'q', apiKey: 'k' }, defaultProvider: 'openai-compatible' });
    const view = await ai.save({ endpoint: null });
    expect(view.endpoint).toBeNull();
    expect(view.defaultProvider).toBeNull();
    expect(secrets.data.size).toBe(0);
  });

  it('CLI agents can be the default without any server', async () => {
    const { ai } = setup();
    expect((await ai.save({ defaultProvider: 'claude-code' })).defaultProvider).toBe('claude-code');
    expect(await ai.defaultProvider()).toBe('claude-code');
  });

  it('persists separate CLI models, forwards them to the runtime and can reset to the default', async () => {
    const { ai, dataDir, secrets } = setup();
    await Promise.all([
      ai.save({ cliModels: { codex: 'gpt-test' }, defaultProvider: 'codex' }),
      ai.save({ cliModels: { 'claude-code': 'sonnet' } }),
    ]);
    const reopened = new AiSettings({ dataDir, secrets });
    expect((await reopened.view()).cliModels).toEqual({ codex: 'gpt-test', 'claude-code': 'sonnet' });
    expect((await reopened.providerConfig()).cliAgents).toMatchObject({
      codex: { model: 'gpt-test', scratchRoot: join(dataDir, 'agent-temp') },
      'claude-code': { model: 'sonnet', scratchRoot: join(dataDir, 'agent-temp') },
    });
    await reopened.save({ cliModels: { codex: null } });
    expect((await reopened.providerConfig()).cliAgents?.codex?.model).toBeUndefined();
    expect((await reopened.providerConfig()).cliAgents?.['claude-code']?.model).toBe('sonnet');
  });

  it('refuses a default server that does not exist and a key without a vault', async () => {
    await expect(setup().ai.save({ defaultProvider: 'openai-compatible' })).rejects.toBeInstanceOf(SettingsError);
    const noVault = setup({ available: false });
    expect((await noVault.ai.view()).canStoreSecrets).toBe(false);
    await expect(noVault.ai.save({ endpoint: { baseUrl: 'https://x.example/v1', model: 'm', apiKey: 'k' } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('lists models; the saved key is sent only to the saved server', async () => {
    const seen: { url: string; auth: string | undefined }[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      seen.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.['authorization'] });
      return new Response(JSON.stringify({ data: [{ id: 'b-model' }, { id: 'a-model' }, { id: 'a-model' }, { nope: 1 }] }), { status: 200 });
    }) as typeof fetch;
    const { ai } = setup({ fetch: fakeFetch });
    await ai.save({ endpoint: { baseUrl: 'https://saved.example/v1', model: 'm', apiKey: 'sk-1' } });
    expect(await ai.listModels()).toEqual(['a-model', 'b-model']);
    expect(await ai.listModels('https://other.example/v1/')).toEqual(['a-model', 'b-model']);
    expect(seen).toEqual([
      { url: 'https://saved.example/v1/models', auth: 'Bearer sk-1' },
      { url: 'https://other.example/v1/models', auth: undefined },
    ]);
  });

  it('maps unreachable servers and HTTP errors to PROVIDER_UNAVAILABLE', async () => {
    const down = setup({ fetch: (async () => Promise.reject(new TypeError('fetch failed'))) as typeof fetch });
    await expect(down.ai.listModels()).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
    const err = setup({ fetch: (async () => new Response('no', { status: 401 })) as typeof fetch });
    await expect(err.ai.listModels('https://x.example/v1')).rejects.toMatchObject({ code: 'PROVIDER_UNAVAILABLE' });
  });
});

it('finds native subscription CLIs under the current profile without depending on the original PC', async () => {
  const profile = join(root, 'Outro Perfil ç');
  const env = { USERPROFILE: profile, LOCALAPPDATA: profile, PATH: '' };
  const codex = join(profile, 'OpenAI', 'Codex', 'bin');
  const claude = join(profile, '.local', 'bin');
  expect(findWindowsClaude(env)).toBeUndefined();
  expect(findWindowsCodex(env)).toBeUndefined();
  await mkdir(join(codex, '1.0'), { recursive: true });
  await mkdir(claude, { recursive: true });
  await writeFile(join(codex, '1.0', 'codex.exe'), '');
  await writeFile(join(claude, 'claude.exe'), '');
  expect(findWindowsCodex(env)).toBe(join(codex, '1.0', 'codex.exe'));
  expect(findWindowsClaude(env)).toBe(join(claude, 'claude.exe'));
  await writeFile(join(codex, 'codex.exe'), '');
  expect(findWindowsCodex(env)).toBe(join(codex, 'codex.exe'));
  expect(findWindowsCodex({ ...env, PATH: codex })).toBeUndefined();
  expect(findWindowsClaude({ ...env, PATH: claude })).toBeUndefined();
  expect(findWindowsClaude({ USERPROFILE: '.' })).toBeUndefined();
});

it('never stores or contacts a plaintext remote endpoint, including a LAN host', async () => {
  const { ai } = setup();
  for (const baseUrl of ['http://10.1.0.2/v1', 'http://elsewhere.example', 'https://user:key@host/v1']) {
    await expect(ai.save({ endpoint: { baseUrl, model: 'demo', apiKey: 'temporary' } })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(ai.listModels(baseUrl)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  }
  for (const baseUrl of ['http://[::1]:11434/v1', 'http://127.0.0.1:11434/v1']) {
    expect((await ai.save({ endpoint: { baseUrl, model: 'demo' } })).endpoint?.local).toBe(true);
  }
});

it('keeps an unsafe legacy endpoint and embedded credentials out of the renderer and provider factory', async () => {
  const { ai, secrets, dataDir } = setup();
  await mkdir(dataDir);
  await writeFile(join(dataDir, 'ai-settings.json'), JSON.stringify({
    version: 1, defaultProvider: 'openai-compatible', endpoint: { baseUrl: 'http://legacy:private@host.test/v1', model: 'model' },
  }));
  await secrets.set('openai-compatible', 'saved');
  expect(await ai.view()).toMatchObject({ defaultProvider: null, endpoint: null });
  expect(await ai.defaultProvider()).toBeNull();
  expect((await ai.providerConfig()).openaiCompatible).toBeUndefined();
  await expect(ai.listModels()).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
});
