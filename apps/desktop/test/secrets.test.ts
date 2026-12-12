import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SecretStore, type SafeStorageLike } from '../src/main/secrets.js';

/** Cifra fake reversível com marcador: decrypt falha em qualquer coisa que não tenha o marcador. */
function fakeStorage(opts: { available?: boolean; backend?: string } = {}): SafeStorageLike {
  const MAGIC = Buffer.from('ENC1');
  return {
    isAsyncEncryptionAvailable: () => Promise.resolve(opts.available ?? true),
    getSelectedStorageBackend: () => opts.backend ?? 'gnome_libsecret',
    encryptStringAsync: (p) => Promise.resolve(Buffer.concat([MAGIC, Buffer.from([...Buffer.from(p)].map((b) => b ^ 0x5a))])),
    decryptStringAsync: (c) => {
      if (!c.subarray(0, 4).equals(MAGIC)) return Promise.reject(new Error('not ciphertext'));
      return Promise.resolve({ result: Buffer.from([...c.subarray(4)].map((b) => b ^ 0x5a)).toString(), shouldReEncrypt: false });
    },
  };
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bf-secrets-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('SecretStore', () => {
  it('round-trips a secret and never writes plaintext to disk', async () => {
    const store = SecretStore.inDir(dir, fakeStorage());
    await store.set('provider.openai', 'sk-super-secret-123');
    expect(await store.get('provider.openai')).toBe('sk-super-secret-123');
    const onDisk = await readFile(join(dir, 'secrets.json'), 'utf8');
    expect(onDisk).not.toContain('sk-super-secret-123');
    expect(Buffer.from(JSON.parse(onDisk)['provider.openai'], 'base64').toString()).not.toContain('sk-super-secret-123');
  });

  it('never returns raw file content: a plaintext entry is rejected, not returned', async () => {
    const store = SecretStore.inDir(dir, fakeStorage());
    await writeFile(join(dir, 'secrets.json'), JSON.stringify({ leaked: Buffer.from('plain-key').toString('base64') }));
    await expect(store.get('leaked')).rejects.toThrow();
  });

  it('refuses to operate without real encryption', async () => {
    await expect(SecretStore.inDir(dir, fakeStorage({ available: false })).set('k', 'v')).rejects.toThrow(/unavailable/);
    await expect(SecretStore.inDir(dir, fakeStorage({ backend: 'basic_text' })).set('k', 'v')).rejects.toThrow(/basic_text/);
    await expect(readFile(join(dir, 'secrets.json'), 'utf8')).rejects.toThrow();
  });

  it('keeps simultaneous changes and treats names as data', async () => {
    const store = SecretStore.inDir(dir, fakeStorage());
    expect(await store.get('constructor')).toBeUndefined();
    expect(await store.has('constructor')).toBe(false);
    await Promise.all([store.set('constructor', 'first'), store.set('second', 'second')]);
    await Promise.all([store.delete('constructor'), store.set('third', 'third')]);
    expect(await store.has('constructor')).toBe(false);
    expect(await store.get('second')).toBe('second');
    expect(await store.get('third')).toBe('third');
  });

  it('handles missing, has and delete; rejects odd names', async () => {
    const store = SecretStore.inDir(dir, fakeStorage());
    expect(await store.get('nope')).toBeUndefined();
    await store.set('a', '1');
    expect(await store.has('a')).toBe(true);
    await store.delete('a');
    expect(await store.has('a')).toBe(false);
    await expect(store.set('../evil', 'x')).rejects.toThrow(/invalid secret name/);
  });
});
