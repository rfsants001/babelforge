import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { safeAiEndpoint, CliModelsSchema, ProviderIdSchema, type AiSettingsView, type IpcRequest } from '@babelforge/contracts';
import { DEFAULT_BASE_URL, isLocalBaseUrl } from '@babelforge/provider-openai-compatible';
import { CLI_AGENT_TIMEOUT_MS, type ProviderConfig } from '@babelforge/runtime';
import { z } from 'zod';
import { findWindowsClaude, findWindowsCodex } from './windows-codex.js';

/** Id de provider que aponta para o servidor OpenAI-compatível configurado. */
export const ENDPOINT_PROVIDER_ID = 'openai-compatible';
/** Agentes CLI da assinatura da pessoa: sempre oferecidos (o `provider.status` diz se o CLI existe). */
export const CLI_AGENT_IDS = ['claude-code', 'codex'] as const;
/** Nome do segredo no cofre do SO. */
export const ENDPOINT_SECRET = 'openai-compatible';
export const MODELS_TIMEOUT_MS = 5_000;
const ENDPOINT_TIMEOUT_MS = 120_000;

const FileSchema = z.object({
  version: z.literal(1),
  endpoint: z.object({ baseUrl: z.string().min(1), model: z.string().min(1), keyRef: z.uuid().nullable().optional() }).nullable(),
  defaultProvider: ProviderIdSchema.nullable(),
  cliModels: CliModelsSchema.optional(),
});
type SettingsFile = z.infer<typeof FileSchema>;

function endpointSecret(endpoint: SettingsFile['endpoint']): string | null {
  if (!endpoint || endpoint.keyRef === null) return null;
  // O arquivo antigo apontava implicitamente para a única chave do provider.
  return endpoint.keyRef === undefined ? ENDPOINT_SECRET : ENDPOINT_SECRET + ':' + endpoint.keyRef;
}

/** Subconjunto do `SecretStore` (injetável nos testes). */
export interface SecretsLike {
  isAvailable(): Promise<boolean>;
  get(name: string): Promise<string | undefined>;
  has(name: string): Promise<boolean>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
}

export interface AiSettingsOptions {
  dataDir: string;
  secrets: SecretsLike;
  /** Fallback de dev: `BF_OPENAI_MODEL`/`BF_OPENAI_BASE_URL` valem enquanto nada foi salvo pela UI. */
  env?: NodeJS.ProcessEnv;
  /** Chamado com a nova config a cada `save` (o main troca a factory de providers). */
  onChange?: (config: ProviderConfig) => void;
  fetch?: typeof fetch;
}

export class SettingsError extends Error {
  constructor(
    readonly code: 'PROVIDER_UNAVAILABLE' | 'VALIDATION_FAILED',
    message: string,
  ) {
    super(message);
    this.name = 'SettingsError';
  }
}

const trimSlash = (u: string): string => u.replace(/\/+$/, '');

/**
 * Escolha da IA pela UI. O arquivo `ai-settings.json` (userData) não guarda segredo;
 * a API key vai para o cofre do SO e nunca volta para o renderer.
 */
export class AiSettings {
  private cached: SettingsFile | undefined;
  private saving = Promise.resolve();

  constructor(private readonly o: AiSettingsOptions) {}

  private get file(): string {
    return join(this.o.dataDir, 'ai-settings.json');
  }

  private async load(): Promise<SettingsFile> {
    if (this.cached) return this.cached;
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(this.file, 'utf8'));
    } catch {
      raw = undefined;
    }
    const parsed = FileSchema.safeParse(raw);
    if (parsed.success) this.cached = parsed.data;
    else {
      const model = this.o.env?.['BF_OPENAI_MODEL'];
      const baseUrl = this.o.env?.['BF_OPENAI_BASE_URL'];
      this.cached = { version: 1, endpoint: model ? { baseUrl: baseUrl ?? DEFAULT_BASE_URL, model, keyRef: null } : null, defaultProvider: null };
    }
    return this.cached;
  }

  private async write(next: SettingsFile): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    await rename(tmp, this.file);
    this.cached = next;
  }

  async view(): Promise<AiSettingsView> {
    const s = await this.load();
    const endpoint = s.endpoint && safeAiEndpoint(s.endpoint.baseUrl) ? s.endpoint : null;
    const secret = endpointSecret(endpoint);
    const hasApiKey = secret !== null && await this.o.secrets.has(secret).catch(() => false);
    return {
      endpoint: endpoint ? { baseUrl: endpoint.baseUrl, model: endpoint.model, hasApiKey, local: isLocalBaseUrl(endpoint.baseUrl) } : null,
      defaultProvider: !endpoint && s.defaultProvider === ENDPOINT_PROVIDER_ID ? null : s.defaultProvider,
      ...(s.cliModels ? { cliModels: s.cliModels } : {}),
      providers: [
        { id: ENDPOINT_PROVIDER_ID, kind: 'endpoint', configured: endpoint !== null },
        ...CLI_AGENT_IDS.map((id) => ({ id, kind: 'cli-agent' as const, configured: true })),
      ],
      canStoreSecrets: await this.o.secrets.isAvailable(),
    };
  }

  /** Provider de projetos novos: o escolhido; senão o servidor, se houver; senão nenhum. */
  async defaultProvider(): Promise<string | null> {
    const s = await this.load();
    if (s.defaultProvider && s.defaultProvider !== ENDPOINT_PROVIDER_ID) return s.defaultProvider;
    return s.endpoint && safeAiEndpoint(s.endpoint.baseUrl) ? ENDPOINT_PROVIDER_ID : null;
  }

  save(req: IpcRequest<'settings.ai.save'>): Promise<AiSettingsView> {
    const result = this.saving.then(() => this.persist(req));
    this.saving = result.then(() => undefined, () => undefined);
    return result;
  }

  private async persist(req: IpcRequest<'settings.ai.save'>): Promise<AiSettingsView> {
    const cur = await this.load();
    const next: SettingsFile = { ...cur };
    const previousSecret = endpointSecret(cur.endpoint);
    let newCredential: { name: string; value: string } | undefined;
    if (req.endpoint === null) {
      next.endpoint = null;
      if (next.defaultProvider === ENDPOINT_PROVIDER_ID) next.defaultProvider = null;
    } else if (req.endpoint) {
      const baseUrl = trimSlash(req.endpoint.baseUrl);
      if (!safeAiEndpoint(baseUrl)) throw new SettingsError('VALIDATION_FAILED', 'Remote providers require HTTPS');
      const sameEndpoint = cur.endpoint !== null && trimSlash(cur.endpoint.baseUrl) === baseUrl;
      const keyRef = req.endpoint.apiKey !== undefined ? randomUUID()
        : sameEndpoint && !req.endpoint.clearApiKey ? cur.endpoint?.keyRef : null;
      next.endpoint = { baseUrl, model: req.endpoint.model, ...(keyRef !== undefined ? { keyRef } : {}) };
      if (keyRef && req.endpoint.apiKey !== undefined) {
        newCredential = { name: ENDPOINT_SECRET + ':' + keyRef, value: req.endpoint.apiKey };
      }
    }
    if (req.defaultProvider !== undefined) {
      if (req.defaultProvider === ENDPOINT_PROVIDER_ID && next.endpoint === null) {
        throw new SettingsError('VALIDATION_FAILED', 'configure the server before choosing it as default');
      }
      next.defaultProvider = req.defaultProvider;
    }
    if (req.cliModels) next.cliModels = { ...cur.cliModels, ...req.cliModels };
    // Só publica o novo slot depois de gravar o ciphertext. Uma falha antes do
    // rename mantém a URL anterior e a referência para a chave anterior juntas.
    if (newCredential) {
      if (!(await this.o.secrets.isAvailable())) {
        throw new SettingsError('VALIDATION_FAILED', 'secure storage unavailable: cannot save an API key');
      }
      await this.o.secrets.set(newCredential.name, newCredential.value);
    }
    try {
      await this.write(next);
    } catch (error) {
      if (newCredential) await this.o.secrets.delete(newCredential.name).catch(() => undefined);
      throw error;
    }
    if (previousSecret && previousSecret !== endpointSecret(next.endpoint)) {
      await this.o.secrets.delete(previousSecret).catch(() => undefined);
    }
    this.o.onChange?.(await this.providerConfig());
    return this.view();
  }

  /** Config do runtime: servidor + key do cofre (se houver). */
  async providerConfig(): Promise<ProviderConfig> {
    const s = await this.load();
    const env = this.o.env ?? process.env;
    const codex = process.platform === 'win32' && findWindowsCodex(env);
    const claude = process.platform === 'win32' && findWindowsClaude(env);
    const scratchRoot = join(this.o.dataDir, 'agent-temp');
    const agent = (id: (typeof CLI_AGENT_IDS)[number]) => {
      const model = s.cliModels?.[id];
      return { scratchRoot, timeoutMs: CLI_AGENT_TIMEOUT_MS, ...(model ? { model } : {}) };
    };
    const cli: ProviderConfig = {
      cliAgents: {
        codex: { ...agent('codex'), ...(codex ? { bin: codex } : {}) },
        'claude-code': { ...agent('claude-code'), ...(claude ? { bin: claude } : {}) },
      },
    };
    if (!s.endpoint || !safeAiEndpoint(s.endpoint.baseUrl)) return cli;
    const secret = endpointSecret(s.endpoint);
    const apiKey = secret ? await this.o.secrets.get(secret).catch(() => undefined) : undefined;
    return {
      ...cli,
      openaiCompatible: { baseUrl: s.endpoint.baseUrl, model: s.endpoint.model, timeoutMs: ENDPOINT_TIMEOUT_MS, ...(apiKey ? { apiKey } : {}) },
    };
  }

  /** `GET <baseUrl>/models`. A key salva só é enviada ao servidor salvo. */
  async listModels(baseUrl?: string): Promise<string[]> {
    const s = await this.load();
    const target = trimSlash(baseUrl ?? s.endpoint?.baseUrl ?? DEFAULT_BASE_URL);
    if (!safeAiEndpoint(target)) throw new SettingsError('VALIDATION_FAILED', 'Remote providers require HTTPS');
    const sameServer = s.endpoint !== null && trimSlash(s.endpoint.baseUrl) === target;
    const secret = sameServer ? endpointSecret(s.endpoint) : null;
    const apiKey = secret ? await this.o.secrets.get(secret).catch(() => undefined) : undefined;
    let res: Response;
    try {
      res = await (this.o.fetch ?? fetch)(`${target}/models`, {
        method: 'GET',
        headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
        signal: AbortSignal.timeout(MODELS_TIMEOUT_MS),
        redirect: 'error',
      });
    } catch {
      throw new SettingsError('PROVIDER_UNAVAILABLE', 'server unreachable');
    }
    if (!res.ok) throw new SettingsError('PROVIDER_UNAVAILABLE', `server answered ${res.status}`);
    const body = (await res.json().catch(() => null)) as { data?: unknown } | null;
    const ids = Array.isArray(body?.data) ? body.data.map((m) => (m as { id?: unknown } | null)?.id) : [];
    return [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 200))].sort();
  }
}
