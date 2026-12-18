import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fixtureJsonAdapter from '@babelforge/adapter-fixture-json';
import rpgMakerAdapter from '@babelforge/adapter-rpgmaker';
import legacyUnrealAdapter from '@babelforge/adapter-unreal-legacy';
import renpyAdapter from '@babelforge/adapter-renpy';
import skyrimAdapter from '@babelforge/adapter-skyrim';
import { createUnityAdapter } from '@babelforge/adapter-unity';
import type { Logger, TranslationProvider } from '@babelforge/contracts';
import {
  createAdapterRegistry,
  createLogger,
  createPipeline,
  createSqliteStores,
  type Pipeline,
  type PipelineTools,
} from '@babelforge/core';
import { createDefaultRegistry } from '@babelforge/engine-detector';
import { createCliAgentProvider, type CliAgentOptions, type CliAgentProfile } from '@babelforge/provider-cli-agent';
import { createMockProvider, type MockProviderOptions } from '@babelforge/provider-mock';
import { createOpenAICompatibleProvider, type OpenAICompatibleOptions } from '@babelforge/provider-openai-compatible';
export { profileUpgrade, saveRecoveryCopy } from './profile-upgrade.js';
import { openDatabase, projectMeter, projectData } from '@babelforge/storage';

/**
 * Composition root. This is the ONLY place that imports concrete adapters and providers;
 * `@babelforge/core` receives them through registries/factories (ESLint enforces it).
 */

export interface ProviderConfig {
  mock?: MockProviderOptions;
  openaiCompatible?: OpenAICompatibleOptions;
  /** Agentes CLI da assinatura da pessoa (`claude-code`, `codex`): sempre disponíveis, isto só ajusta modelo/timeout. */
  cliAgents?: Partial<Record<CliAgentProfile, Omit<CliAgentOptions, 'profile'>>>;
}

/** Um lote de agente CLI leva bem mais que uma chamada HTTP (o CLI sobe, autentica e raciocina). */
export const CLI_AGENT_TIMEOUT_MS = 150_000;

/** One instance per id for the lifetime of the factory, so stateful providers (mock call counts) behave. */
export function createProviderFactory(config: ProviderConfig = {}): (id: string) => TranslationProvider | undefined {
  const cache = new Map<string, TranslationProvider>();
  return (id) => {
    const hit = cache.get(id);
    if (hit) return hit;
    let provider: TranslationProvider | undefined;
    if (id === 'mock') provider = createMockProvider(config.mock);
    else if (id === 'openai-compatible' && config.openaiCompatible) provider = createOpenAICompatibleProvider(config.openaiCompatible);
    else if (id === 'claude-code' || id === 'codex')
      provider = createCliAgentProvider({ timeoutMs: CLI_AGENT_TIMEOUT_MS, ...config.cliAgents?.[id], profile: id });
    if (provider) cache.set(id, provider);
    return provider;
  };
}

/** Walks up from this file looking for the monorepo `sidecars/` folder. */
function findSidecars(): string | undefined {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const candidate = join(dir, 'sidecars');
    if (existsSync(join(candidate, 'Cargo.toml'))) return candidate;
    dir = dirname(dir);
  }
  return undefined;
}

/**
 * Tool paths: explicit overrides > env (`BF_GENPAT`, `BF_MAKENSIS`, `BF_PATCHER_EXE`, `BF_PATCHER_BIN`) > repo build output.
 * GenPat/makensis fall back to PATH (resolved by the builders).
 */
export function resolveTools(overrides: Partial<PipelineTools> = {}, env: NodeJS.ProcessEnv = process.env): PipelineTools {
  const sidecars = findSidecars();
  const firstExisting = (...paths: (string | undefined)[]): string | undefined => paths.find((p) => p !== undefined && existsSync(p));
  const exe = overrides.patcherExe ?? env['BF_PATCHER_EXE']
    ?? firstExisting(sidecars && join(sidecars, 'target/x86_64-pc-windows-msvc/release/bf-patcher.exe'))
    ?? 'bf-patcher.exe';
  const bin = overrides.patcherBin ?? env['BF_PATCHER_BIN']
    ?? firstExisting(sidecars && join(sidecars, 'target/release/bf-patcher'), sidecars && join(sidecars, 'target/debug/bf-patcher'));
  const unityRid = process.platform === 'win32' ? 'win-x64' : 'linux-x64';
  const unityExecutable = process.platform === 'win32' ? 'bf-unity.exe' : 'bf-unity';
  const unityBin = overrides.unityBin ?? env['BF_UNITY_BIN'] ?? firstExisting(
    sidecars && join(sidecars, 'bf-unity/bin/Release/net8.0', unityRid, 'publish', unityExecutable),
    sidecars && join(sidecars, 'bf-unity/bin/Release/net8.0', unityExecutable),
    sidecars && join(sidecars, 'bf-unity/bin/Debug/net8.0', unityExecutable),
  );
  const genPat = overrides.genPat ?? env['BF_GENPAT'];
  const makensis = overrides.makensis ?? env['BF_MAKENSIS'];
  return {
    patcherExe: exe,
    ...(unityBin ? { unityBin } : {}),
    ...(bin ? { patcherBin: bin } : {}),
    ...(genPat ? { genPat } : {}),
    ...(makensis ? { makensis } : {}),
  };
}

export interface RuntimeOptions {
  /** SQLite file (created with migrations), or `:memory:` for an ephemeral run. */
  dbPath: string;
  logger?: Logger;
  logLevel?: 'debug' | 'info' | 'warn' | 'error';
  tools?: Partial<PipelineTools>;
  providers?: ProviderConfig;
  /** Replaces the builtin provider factory (tests). */
  providerFactory?: (id: string) => TranslationProvider | undefined;
}

export interface Runtime {
  pipeline: Pipeline;
  meter?: ReturnType<typeof projectMeter>;
  projectData?: ReturnType<typeof projectData>;
  /** Same factory the pipeline uses (readiness checks in the desktop app). */
  providers: (id: string) => TranslationProvider | undefined;
  close(): void;
}

export function createRuntime(opts: RuntimeOptions): Runtime {
  const memory = opts.dbPath === ':memory:';
  if (!memory) mkdirSync(dirname(resolve(opts.dbPath)), { recursive: true });
  const db = openDatabase(memory ? opts.dbPath : resolve(opts.dbPath));
  const logger = opts.logger ?? createLogger({ level: opts.logLevel ?? 'warn' });
  const providers = opts.providerFactory ?? createProviderFactory(opts.providers);
  const tools = resolveTools(opts.tools);
  const unity = tools.unityBin;
  const adapters = [fixtureJsonAdapter, skyrimAdapter, renpyAdapter, rpgMakerAdapter, legacyUnrealAdapter];
  if (unity) adapters.push(createUnityAdapter(unity));
  const pipeline = createPipeline({
    adapters: createAdapterRegistry(adapters),
    detectors: createDefaultRegistry(),
    providerFactory: providers,
    stores: createSqliteStores(db),
    logger,
    tools,
  });
  return { pipeline, providers, meter: projectMeter(db), projectData: projectData(db), close: () => db.close() };
}
