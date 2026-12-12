import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** Subconjunto de `safeStorage` do Electron (injetável em testes). */
export interface SafeStorageLike {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(plain: string): Promise<Buffer>;
  decryptStringAsync(cipher: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
  /** Linux: 'basic_text' significa sem cofre real (texto quase puro). */
  getSelectedStorageBackend?(): string;
}

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/**
 * Cofre de segredos (API keys) sobre `safeStorage` (DPAPI no Windows).
 * O arquivo guarda apenas ciphertext em base64; se o SO não oferece cifragem
 * real, recusa gravar em vez de cair em texto puro.
 */
export class SecretStore {
  private writing = Promise.resolve();
  constructor(
    private readonly file: string,
    private readonly storage: SafeStorageLike,
  ) {}

  static inDir(dir: string, storage: SafeStorageLike): SecretStore {
    return new SecretStore(join(dir, 'secrets.json'), storage);
  }

  private async assertAvailable(): Promise<void> {
    if (!(await this.storage.isAsyncEncryptionAvailable())) {
      throw new Error('secure storage unavailable: refusing to handle secrets');
    }
    if (this.storage.getSelectedStorageBackend?.() === 'basic_text') {
      throw new Error('secure storage backend is basic_text: refusing to handle secrets');
    }
  }

  private static assertName(name: string): void {
    if (!NAME_RE.test(name)) throw new Error('invalid secret name');
  }

  private async load(): Promise<Record<string, string>> {
    const out: Record<string, string> = Object.create(null) as Record<string, string>;
    try {
      const raw = JSON.parse(await readFile(this.file, 'utf8')) as unknown;
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out;
      for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') out[k] = v;
      return out;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return out;
      throw e;
    }
  }

  private async save(data: Record<string, string>): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify(data), { mode: 0o600 });
    await rename(tmp, this.file);
  }

  /** O SO oferece cifragem real? (a UI esconde o campo de API key quando não). */
  async isAvailable(): Promise<boolean> {
    return this.assertAvailable().then(
      () => true,
      () => false,
    );
  }

  private mutate(update: (data: Record<string, string>) => boolean): Promise<void> {
    const result = this.writing.then(async () => {
      const data = await this.load();
      if (update(data)) await this.save(data);
    });
    this.writing = result.catch(() => undefined);
    return result;
  }

  async set(name: string, value: string): Promise<void> {
    SecretStore.assertName(name);
    await this.assertAvailable();
    const ciphertext = (await this.storage.encryptStringAsync(value)).toString('base64');
    return this.mutate((data) => {
      data[name] = ciphertext;
      return true;
    });
  }

  /** Devolve o segredo decifrado ou `undefined`; nunca devolve o conteúdo bruto do arquivo. */
  async get(name: string): Promise<string | undefined> {
    SecretStore.assertName(name);
    await this.assertAvailable();
    const enc = (await this.load())[name];
    if (enc === undefined) return undefined;
    // Entrada que não seja ciphertext válido faz decryptString lançar: não há fallback.
    return (await this.storage.decryptStringAsync(Buffer.from(enc, 'base64'))).result;
  }

  async has(name: string): Promise<boolean> {
    SecretStore.assertName(name);
    return (await this.load())[name] !== undefined;
  }

  async delete(name: string): Promise<void> {
    SecretStore.assertName(name);
    return this.mutate((data) => Object.hasOwn(data, name) && delete data[name]);
  }
}
