import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  GlossarySuggestRequest,
  GlossarySuggestResponse,
  HealthCheckResult,
  ProviderInfo,
  Result,
  ReviewRequest,
  ReviewResponse,
  TranslationProvider,
  TranslationRequest,
  TranslationResponse,
  Usage,
} from '@babelforge/contracts';
import { UsageSchema } from '@babelforge/contracts';
import {
  buildGlossaryMessage,
  buildReviewMessage,
  buildUserMessage,
  estimateTokens,
  fail,
  GLOSSARY_JSON_SCHEMA,
  GLOSSARY_SYSTEM_PROMPT,
  readGlossarySuggestion,
  readReview,
  readTranslation,
  RESPONSE_JSON_SCHEMA,
  REVIEW_JSON_SCHEMA,
  REVIEW_SYSTEM_PROMPT,
  SYSTEM_PROMPT,
} from '@babelforge/provider-kit';

/**
 * Provider `cli-agent` (ADR-006, SECURITY T5/T6): chama o binário oficial que a pessoa já instalou
 * e autenticou (assinatura dela), em modo não interativo. Nunca lê credenciais nem automatiza login.
 *
 * Isolamento por chamada: cwd numa pasta temporária vazia, nenhuma ferramenta (Claude: `--tools ""`;
 * Codex: sandbox `read-only`), sem MCP, hooks ou config do usuário, sessão não persistida.
 * O lote vai pelo stdin como DADO; a resposta passa pela mesma checagem estrita dos outros providers.
 *
 * Flags verificadas no `--help` de Claude Code 2.1.332 e codex-cli 0.174.0 (2026-12-07).
 */
export type CliAgentProfile = 'claude-code' | 'codex';

export interface CliAgentOptions {
  profile: CliAgentProfile;
  /** Binário; padrão `claude` ou `codex` no PATH. */
  bin?: string;
  /** Modelo; padrão o do próprio CLI/assinatura. */
  model?: string;
  timeoutMs: number;
  /** App-owned working folder; defaults to the OS temporary directory for standalone callers. */
  scratchRoot?: string;
  /** Provider id; padrão = profile. */
  id?: string;
}

const PROFILES: Record<CliAgentProfile, { bin: string; displayName: string }> = {
  'claude-code': { bin: 'claude', displayName: 'Claude Code (assinatura)' },
  codex: { bin: 'codex', displayName: 'Codex CLI (assinatura)' },
};

// Per-invocation only. The translation worker has no use for coding tools, skill catalogs
// or project instructions. Keep the account, model, approvals and sandbox independent.
const CODEX_TEXT_CONFIG = [
  'web_search="disabled"',
  'project_doc_max_bytes=0',
  ...[
    'shell_tool', 'apps', 'plugins', 'remote_plugin', 'browser_use', 'computer_use',
    'image_generation', 'view_image', 'multi_agent', 'multi_agent_v2', 'sleep_tool',
    'goals', 'tool_suggest', 'incremental_tools',
  ].map((feature) => `features.${feature}=false`),
].flatMap((setting) => ['-c', setting]);

/** Teto de saída lida de um processo (o lote maior cabe com folga). */
const MAX_OUTPUT = 8 * 1024 * 1024;

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** spawn sem shell, com stdin, timeout e cancelamento; erros de spawn viram Result. */
function run(
  bin: string,
  args: string[],
  opts: { cwd: string; stdin: string; timeoutMs: number; signal?: AbortSignal | undefined },
): Promise<Result<RunResult>> {
  return new Promise((resolve) => {
    let settled = false;
    let interruption: Result<RunResult> | undefined;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;
    const done = (r: Result<RunResult>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(closeTimer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve(r);
    };
    const child = spawn(bin, args, { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'], shell: false, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => {
      if (stdout.length < MAX_OUTPUT) stdout += d.toString('utf8');
    });
    child.stderr.on('data', (d: Buffer) => {
      if (stderr.length < MAX_OUTPUT) stderr += d.toString('utf8');
    });
    const stop = (reason: Result<RunResult>): void => {
      if (settled || interruption) return;
      interruption = reason;
      child.kill('SIGKILL');
      // Wait for close before removing the working directory. Inherited pipes can keep close pending.
      closeTimer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        done(reason);
      }, 3_000);
    };
    const timer = setTimeout(() => stop(fail('PROVIDER_TIMEOUT', `timeout após ${opts.timeoutMs}ms`)), opts.timeoutMs);
    const onAbort = () => stop(fail('CANCELLED', 'requisição cancelada'));
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.on('error', (e: NodeJS.ErrnoException) => {
      const missing = e.code === 'ENOENT';
      done(interruption ??
        fail(
          'PROVIDER_UNAVAILABLE',
          missing ? 'cliente da IA não encontrado no PATH' : 'falha ao iniciar o cliente da IA',
          missing ? 'instale o CLI e faça login nele uma vez' : undefined,
        ),
      );
    });
    child.on('close', (code) => done(interruption ?? { ok: true, value: { code, stdout, stderr } }));
    child.stdin.on('error', () => undefined);
    if (opts.signal?.aborted) onAbort();
    else child.stdin.end(opts.stdin);
  });
}

/** A última linha só serve para classificar a falha. A saída pode conter dados do jogo. */
function cliFailure(name: string, output: string, exitCode?: number | null): Result<never> {
  const last = output.trimEnd().split('\n').at(-1) ?? '';
  if (/\b(?:rate[ _-]+limit|usage[ _-]+limit|limit[ _-]+reached|quota|too many requests)\b/i.test(last)) {
    return fail('PROVIDER_RATE_LIMIT', 'Limite de uso atingido no ' + name + '.');
  }
  if (/not (?:logged|signed) in|login required|unauthenticated|authentication (?:failed|required)|please (?:log|sign) in/i.test(last)) {
    return fail('PROVIDER_LOGIN_REQUIRED', 'Sign in to ' + name);
  }
  if (/model (?:not found|is not supported|unavailable)|unknown model|unsupported model|invalid model|model_not_found/i.test(last)) {
    return fail('PROVIDER_MODEL_MISSING', 'Check model selection in ' + name);
  }
  const code = typeof exitCode === 'number' ? ' (código ' + exitCode + ')' : '';
  return fail('PROVIDER_UNAVAILABLE', name + ' não concluiu a chamada' + code + '.');
}

interface AgentReply {
  text: string;
  model: string;
  usage?: Usage;
}

/** `claude -p --output-format json`: `{ result, is_error, usage, modelUsage }`. */
function readClaude(stdout: string, fallbackModel: string): Result<AgentReply> {
  let body: {
    result?: unknown;
    is_error?: unknown;
    usage?: { input_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number; output_tokens?: number };
    modelUsage?: Record<string, unknown>;
    total_cost_usd?: unknown;
  };
  try {
    body = JSON.parse(stdout) as typeof body;
  } catch {
    return fail('PROVIDER_BAD_RESPONSE', 'saída do claude não é JSON');
  }
  if (body?.is_error === true) return cliFailure('Claude Code', typeof body.result === 'string' ? body.result : '');
  if (typeof body?.result !== 'string') return fail('PROVIDER_BAD_RESPONSE', 'saída do Claude Code sem resultado');
  const u = body.usage;
  const measured = UsageSchema.safeParse({
    inputTokens: (u?.input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0),
    outputTokens: u?.output_tokens,
    ...(u?.cache_read_input_tokens !== undefined ? { cachedInputTokens: u.cache_read_input_tokens } : {}),
    ...(typeof body.total_cost_usd === 'number' ? { costUsd: body.total_cost_usd } : {}),
  });
  const usage = measured.success ? measured.data : undefined;
  const model = Object.keys(body.modelUsage ?? {})[0] ?? fallbackModel;
  return { ok: true, value: { text: body.result, model, ...(usage ? { usage } : {}) } };
}

function readCodexTelemetry(stdout: string, fallbackModel: string): Omit<AgentReply, 'text'> {
  const lines = stdout.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line?.includes('"turn.completed"')) continue;
    try {
      const event = JSON.parse(line) as {
        type?: string;
        model?: unknown;
        usage?: { input_tokens?: unknown; output_tokens?: unknown; cached_input_tokens?: unknown };
      };
      if (event.type !== 'turn.completed') continue;
      const usage = UsageSchema.safeParse({
        inputTokens: event.usage?.input_tokens,
        outputTokens: event.usage?.output_tokens,
        cachedInputTokens: event.usage?.cached_input_tokens,
      });
      return {
        model: typeof event.model === 'string' && event.model ? event.model : fallbackModel,
        ...(usage.success ? { usage: usage.data } : {}),
      };
    } catch {
      // A malformed event is independent of the structured translation in the last-message file.
    }
  }
  return { model: fallbackModel };
}

async function removeSandbox(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 75 }).catch(() => {
    // Some Windows background processes release their handles after the child exits.
    // A cleanup error must never replace a successful response or the provider's original error.
    setTimeout(() => {
      void rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 }).catch(() => undefined);
    }, 5_000).unref();
  });
}

export function createCliAgentProvider(options: CliAgentOptions): TranslationProvider {
  const profile = PROFILES[options.profile];
  const bin = options.bin ?? profile.bin;
  const modelLabel = options.model ?? `${options.profile}-default`;
  const info: ProviderInfo = {
    id: options.id ?? options.profile,
    kind: 'cli-agent',
    displayName: profile.displayName,
    local: false,
    models: [modelLabel],
  };

  async function withSandbox<T>(fn: (dir: string) => Promise<Result<T>>): Promise<Result<T>> {
    const root = options.scratchRoot ?? tmpdir();
    let dir: string | undefined;
    try {
      if (options.scratchRoot) await mkdir(root, { recursive: true, mode: 0o700 });
      dir = await mkdtemp(join(root, 'bf-agent-'));
      return await fn(dir);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!dir || code === 'EACCES' || code === 'EPERM' || code === 'EBUSY' || code === 'EROFS' || code === 'ENOSPC') {
        return fail('TEMP_WORKSPACE_UNAVAILABLE', 'não foi possível usar a pasta temporária da IA');
      }
      return fail('PROVIDER_UNAVAILABLE', 'falha ao executar o cliente da IA');
    } finally {
      if (dir) await removeSandbox(dir);
    }
  }

  /** One isolated CLI call. Only the request data travels through stdin. */
  async function ask(system: string, data: string, schema: object, signal?: AbortSignal): Promise<Result<AgentReply>> {
    return withSandbox(async (cwd) => {
      if (options.profile === 'claude-code') {
        const args = [
          '-p',
          '--output-format', 'json',
          '--tools', '',
          '--strict-mcp-config',
          '--disable-slash-commands',
          '--no-session-persistence',
          // Só settings do projeto (o cwd temporário não tem nenhum): nada de hooks/plugins do usuário.
          '--setting-sources', 'project',
          '--system-prompt', system,
          ...(options.model ? ['--model', options.model] : []),
        ];
        const res = await run(bin, args, { cwd, stdin: data, timeoutMs: options.timeoutMs, signal });
        if (!res.ok) return res;
        if (res.value.code !== 0 && !res.value.stdout.trim()) {
          return cliFailure('Claude Code', res.value.stderr, res.value.code);
        }
        return readClaude(res.value.stdout, modelLabel);
      }
      // Only our bundled task instructions go here. In particular, game data is never
      // interpolated into TOML, command arguments or the instructions file.
      const instructions = join(cwd, 'instructions.md');
      await writeFile(instructions, system, { mode: 0o600 });
      const schemaFile = join(cwd, 'schema.json');
      const out = join(cwd, 'last-message.json');
      await writeFile(schemaFile, JSON.stringify(schema));
      const args = [
        'exec',
        '--json',
        '--sandbox', 'read-only',
        '--skip-git-repo-check',
        '--ephemeral',
        '--ignore-user-config',
        '--ignore-rules',
        '--color', 'never',
        '-C', cwd,
        ...CODEX_TEXT_CONFIG,
        '-c', `model_instructions_file=${JSON.stringify(instructions)}`,
        '--output-schema', schemaFile,
        '-o', out,
        ...(options.model ? ['-m', options.model] : []),
        '-',
      ];
      const res = await run(bin, args, { cwd, stdin: data, timeoutMs: options.timeoutMs, signal });
      if (!res.ok) return res;
      const text = await readFile(out, 'utf8').catch(() => '');
      if (!text.trim()) return cliFailure('Codex', res.value.stderr, res.value.code);
      return { ok: true, value: { text, ...readCodexTelemetry(res.value.stdout, modelLabel) } };
    });
  }

  return {
    info,

    /** Só confere se o binário existe e roda (`--version`): não gasta cota da assinatura. */
    async healthCheck(signal?: AbortSignal): Promise<Result<HealthCheckResult>> {
      const started = performance.now();
      const res = await withSandbox((cwd) => run(bin, ['--version'], { cwd, stdin: '', timeoutMs: 15_000, signal }));
      if (!res.ok) return res;
      if (res.value.code !== 0) return cliFailure(profile.displayName, '', res.value.code);
      return { ok: true, value: { latencyMs: Math.round(performance.now() - started), model: modelLabel } };
    },

    async translate(req: TranslationRequest, signal?: AbortSignal): Promise<Result<TranslationResponse>> {
      // Never transmit long workspace hashes, paths or archive addresses when a
      // short request-local id suffices. Validate the exact set before restoring ids.
      const compact = req.segments.every(s => s.id.startsWith('unreal:'));
      const data = compact ? {
        ...req, segments: req.segments.map((s, index) => {
          const { file, key, ...context } = s.context;
          return { ...s, id: String(index + 1), context: {
            ...context, file: context.scene ?? file?.split('/').pop() ?? '',
            ...(key ? { key: key.split('/').pop()!.split('#')[0] } : {}),
          } };
        }),
      } : req;
      const reply = await ask(SYSTEM_PROMPT, buildUserMessage(data), RESPONSE_JSON_SCHEMA, signal);
      if (compact && reply.ok) {
        const result = readTranslation(data, reply.value.text, reply.value.model, reply.value.usage);
        if (!result.ok) return result;
        const items = result.value.items.map(item => ({ ...item, id: req.segments[Number(item.id) - 1]!.id }));
        return { ok: true, value: { ...result.value, items } };
      }
      return reply.ok ? readTranslation(req, reply.value.text, reply.value.model, reply.value.usage) : reply;
    },

    async review(req: ReviewRequest, signal?: AbortSignal): Promise<Result<ReviewResponse>> {
      const reply = await ask(REVIEW_SYSTEM_PROMPT, buildReviewMessage(req), REVIEW_JSON_SCHEMA, signal);
      return reply.ok ? readReview(req, reply.value.text, reply.value.model, reply.value.usage) : reply;
    },

    async suggestGlossary(req: GlossarySuggestRequest, signal?: AbortSignal): Promise<Result<GlossarySuggestResponse>> {
      const reply = await ask(GLOSSARY_SYSTEM_PROMPT, buildGlossaryMessage(req), GLOSSARY_JSON_SCHEMA, signal);
      return reply.ok ? readGlossarySuggestion(req, reply.value.text, reply.value.model, reply.value.usage) : reply;
    },

    estimateTokens,
  };
}
