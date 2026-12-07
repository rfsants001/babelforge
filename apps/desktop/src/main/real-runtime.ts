import { join } from 'node:path';
import type { Logger, TranslationProvider } from '@babelforge/contracts';
import type { PipelineTools } from '@babelforge/core';
import { createProviderFactory, createRuntime, resolveTools, type ProviderConfig, type Runtime } from '@babelforge/runtime';

export interface RealRuntimeOptions {
  dataDir: string;
  tools?: Partial<PipelineTools>;
  providers?: ProviderConfig;
  /** Substitui a factory de providers (testes). */
  providerFactory?: (id: string) => TranslationProvider | undefined;
  logger?: Logger;
  /** Padrão `<dataDir>/babelforge.db`; `:memory:` nos testes. */
  dbPath?: string;
  /** Só dev/teste (smoke E2E): o id `ollama` da UI passa a apontar para o provider `mock`. */
  mockProvider?: boolean;
}

/**
 * Runtime do app: SQLite em `userData/babelforge.db`; as ferramentas são resolvidas uma vez
 * e o mesmo conjunto vai para o pipeline e para o RealCore.
 */
export function openAppRuntime(o: RealRuntimeOptions): { runtime: Runtime; tools: PipelineTools } {
  const tools = resolveTools(o.tools ?? {});
  const runtime = createRuntime({
    dbPath: o.dbPath ?? join(o.dataDir, 'babelforge.db'),
    tools,
    providerFactory: aliasProviders(o.providerFactory ?? createProviderFactory(o.providers), o.mockProvider === true),
    ...(o.logger ? { logger: o.logger } : {}),
  });
  return { runtime, tools };
}

/**
 * Provider de IA configurado por ambiente (ainda não há tela de configurações):
 * BF_OPENAI_MODEL (obrigatório para ativar) e BF_OPENAI_BASE_URL (padrão: Ollama local).
 * A API key vem do cofre (`SecretStore`), nunca do ambiente.
 */
export function providerConfigFromEnv(env: NodeJS.ProcessEnv, apiKey?: string): ProviderConfig {
  const model = env['BF_OPENAI_MODEL'];
  if (!model) return {};
  const baseUrl = env['BF_OPENAI_BASE_URL'];
  return { openaiCompatible: { model, timeoutMs: 120_000, ...(baseUrl ? { baseUrl } : {}), ...(apiKey ? { apiKey } : {}) } };
}

/** Ids da UI (`ollama`, `openai-compatible:lmstudio`) apontam para o provider openai-compatible configurado. */
export function aliasProviders(
  base: (id: string) => TranslationProvider | undefined,
  mockForUi = false,
): (id: string) => TranslationProvider | undefined {
  if (mockForUi) return (id) => base(id === 'ollama' || id.startsWith('openai-compatible:') ? 'mock' : id);
  return (id) => base(id) ?? (id === 'ollama' || id.startsWith('openai-compatible:') ? base('openai-compatible') : undefined);
}
