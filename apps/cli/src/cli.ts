import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { BfError, GlossaryEntry, PipelineEvent, Result, ValidationIssue } from '@babelforge/contracts';
import { createLogger, type PipelineRequest, type PipelineResult, type StageName } from '@babelforge/core';
import { createRuntime, type ProviderConfig, type Runtime } from '@babelforge/runtime';
import { Args, parse, UsageError } from './args.js';
import { EXIT, exitCodeFor } from './exit-codes.js';

export interface CliIo {
  stdout(text: string): void;
  stderr(text: string): void;
  env: NodeJS.ProcessEnv;
  cwd: string;
}

const HELP = `bf: Babelforge CLI

Uso: bf <comando> [-p <projeto|jogo>] [opções]   (todos aceitam --json)

  scan      [--path <dir>] [--store manual]      registra/lista jogos
  inspect   <jogo>                               engine, adapter e relatório de compatibilidade
  extract   -p <proj>                            extrai segmentos
  translate -p <proj> [--provider id] [--batch N] [--reuse-from <projeto>] [--resume [--job id]]
  review    -p <proj> --reviewer id              revisão por IA (outro modelo); vira aviso com sugestão
  validate  -p <proj>                            regras de validação (bloqueantes impedem o apply)
  build     -p <proj>                            apply + build + verify do adapter
  patch     -p <proj> [--out <dir>]              gera o .bfpatch
  installer -p <proj> [--out <arquivo.exe>]      verifica o patch numa cópia e gera o instalador
  pipeline  -p <proj> [--to <estágio>] [--resume] ciclo completo (padrão: --to installer)
  jobs      [-p <proj>] [<id>]                   estado dos jobs (SQLite)
  glossary  list|suggest|accept -p <proj>        glossário: suggest --provider id; accept [--term T]... | --all

-p aceita um projeto (babelforge.project.json) ou a pasta de um jogo; nesse caso o workspace
vai para --work <dir> (padrão ./.babelforge/projects/<jogo>) e os estágios anteriores rodam antes.
Estágios: inspect project extract translate review validate apply build patch verify installer
(review só roda com --reviewer ou um revisor salvo no projeto).

Opções: --source en --target pt-BR --provider mock|openai-compatible|claude-code|codex --base-url --model
        --reviewer id --style-guide "texto" (ficam salvos no projeto)
        --api-key-env VAR --batch N --retries N --author nome --anchor arquivo --db arquivo
        --genpat/--makensis/--patcher-exe/--patcher-bin caminho  --verbose  --json

--json: uma linha JSON por evento ({"type":"stage.start",...}) e a última linha é
{"type":"result","ok":true|false,...}. Logs vão para stderr.

Exit codes: 0 ok · 1 erro interno · 2 uso · 10 jogo/workspace ausente · 11 engine/adapter ·
12 jogo protegido · 13 hash de origem · 20 validação · 30 provider · 40 build/verify ·
41 teste do patch · 42 instalador · 43 sidecar · 130 cancelado
`;

const slug = (s: string): string => s.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'game';
const isDir = (p: string): boolean => existsSync(p) && statSync(p).isDirectory();
const hasProject = (dir: string): boolean => existsSync(join(dir, 'babelforge.project.json'));

/** commands that run a fixed stage range on an existing project; without a project they start at `inspect`. */
const STAGE_COMMANDS: Record<string, [StageName, StageName]> = {
  extract: ['extract', 'extract'],
  translate: ['translate', 'translate'],
  review: ['review', 'review'],
  validate: ['validate', 'validate'],
  build: ['apply', 'build'],
  patch: ['patch', 'patch'],
  installer: ['verify', 'installer'],
};

class Output {
  constructor(
    private readonly io: CliIo,
    readonly json: boolean,
  ) {}

  line(obj: unknown): void {
    this.io.stdout(`${JSON.stringify(obj)}\n`);
  }

  text(s: string): void {
    this.io.stdout(`${s}\n`);
  }

  event(e: PipelineEvent): void {
    if (this.json) return this.line(e);
    switch (e.type) {
      case 'stage.start': return this.text(`> ${e.stage}`);
      case 'stage.done': return this.text(`  ok ${e.stage} (${e.durationMs} ms)`);
      case 'stage.error': return this.io.stderr(`  falhou ${e.stage}\n`);
      case 'validation.issues': return this.text(`  validação: ${e.count} problema(s)`);
      default: return;
    }
  }

  ok(command: string, data: unknown, human: string[] = []): number {
    if (this.json) this.line({ type: 'result', ok: true, command, exitCode: 0, data });
    else for (const l of human) this.text(l);
    return EXIT.ok;
  }

  fail(command: string, error: BfError, exitCode = exitCodeFor(error.code)): number {
    if (this.json) this.line({ type: 'result', ok: false, command, exitCode, error: { code: error.code, message: error.message, ...(error.hint ? { hint: error.hint } : {}) } });
    else this.io.stderr(`erro [${error.code}]: ${error.message}${error.hint ? `\n  dica: ${error.hint}` : ''}\n`);
    return exitCode;
  }

  usage(command: string, message: string): number {
    if (this.json) this.line({ type: 'result', ok: false, command, exitCode: EXIT.usage, error: { code: 'USAGE', message } });
    else this.io.stderr(`uso: ${message}\n(bf --help)\n`);
    return EXIT.usage;
  }
}

interface Target {
  projectDir: string;
  gamePath?: string;
  existing: boolean;
}

function providerConfig(args: Args, env: NodeJS.ProcessEnv): ProviderConfig {
  const model = args.str('model');
  const provider = args.str('provider');
  const timeoutMs = args.int('timeout-ms', 1);
  // Agentes CLI: usam o login/assinatura do próprio CLI; aqui só modelo e timeout.
  if (provider === 'claude-code' || provider === 'codex') {
    return { cliAgents: { [provider]: { ...(model ? { model } : {}), ...(timeoutMs ? { timeoutMs } : {}) } } };
  }
  if (provider !== 'openai-compatible' && model === undefined) return {};
  if (model === undefined) throw new UsageError('--provider openai-compatible exige --model');
  const baseUrl = args.str('base-url');
  const keyVar = args.str('api-key-env');
  const apiKey = keyVar ? env[keyVar] : undefined;
  if (keyVar && !apiKey) throw new UsageError(`variável de ambiente ${keyVar} vazia ou ausente`);
  return {
    openaiCompatible: {
      model,
      timeoutMs: timeoutMs ?? 120_000,
      ...(baseUrl ? { baseUrl } : {}),
      ...(apiKey ? { apiKey } : {}),
    },
  };
}

function openRuntime(args: Args, io: CliIo, dbPath: string): Runtime {
  const level = args.flag('verbose') ? 'info' : 'warn';
  const tool = (flag: string): string | undefined => args.str(flag);
  return createRuntime({
    dbPath,
    logger: createLogger({ level, sink: (l) => io.stderr(`${l}\n`) }),
    providers: providerConfig(args, io.env),
    tools: {
      ...(tool('genpat') ? { genPat: tool('genpat') as string } : {}),
      ...(tool('makensis') ? { makensis: tool('makensis') as string } : {}),
      ...(tool('patcher-exe') ? { patcherExe: tool('patcher-exe') as string } : {}),
      ...(tool('patcher-bin') ? { patcherBin: tool('patcher-bin') as string } : {}),
    },
  });
}

/** A game folder may keep the actual install in a conventional `game/` subfolder (the fixture does). */
async function locateGame(path: string): Promise<string> {
  if (!isDir(join(path, 'game'))) return path;
  const probe = createRuntime({ dbPath: ':memory:', logLevel: 'error' });
  try {
    const direct = await probe.pipeline.inspect(path);
    return direct.ok ? path : join(path, 'game');
  } finally {
    probe.close();
  }
}

async function resolveTarget(args: Args, io: CliIo, opts: { inspectFallback: boolean; positional?: boolean }): Promise<Target | undefined> {
  const p = args.str('project') ?? (opts.positional === false ? undefined : args.positionals[0]);
  if (p === undefined) return undefined;
  const abs = resolve(io.cwd, p);
  if (hasProject(abs)) return { projectDir: abs, existing: true };
  const work = args.str('work');
  const projectDir = work ? resolve(io.cwd, work) : resolve(io.cwd, '.babelforge', 'projects', slug(basename(abs)));
  const gamePath = opts.inspectFallback && isDir(abs) ? await locateGame(abs) : abs;
  return { projectDir, gamePath, existing: hasProject(projectDir) };
}

function request(args: Args, target: Target, from: StageName | undefined, to: StageName): PipelineRequest {
  const provider = args.str('provider');
  const reviewer = args.str('reviewer');
  const styleGuide = args.str('style-guide');
  const batch = args.int('batch', 1);
  const reuseFrom = args.str('reuse-from');
  const retries = args.int('retries', 0);
  const authors = args.list('author');
  const out = args.str('out');
  const anchor = args.str('anchor');
  const outPath = out ? resolve(out) : undefined;
  return {
    projectDir: target.projectDir,
    ...(target.gamePath ? { gamePath: target.gamePath } : {}),
    languages: { source: args.str('source') ?? 'en', target: args.str('target') ?? 'pt-BR' },
    ...(provider ? { provider } : {}),
    ...(reviewer ? { reviewer } : {}),
    ...(styleGuide !== undefined ? { styleGuide } : {}),
    ...(from ? { from } : {}),
    to,
    ...(reuseFrom ? { reuseFrom: resolve(reuseFrom) } : {}),
    ...(batch !== undefined ? { batchSize: batch } : {}),
    ...(retries !== undefined ? { maxRetries: retries } : {}),
    ...(authors.length > 0 ? { authors } : {}),
    ...(anchor ? { anchorFile: anchor } : {}),
    ...(outPath && args.command === 'patch' ? { patchDir: outPath } : {}),
    ...(outPath && (args.command === 'installer' || args.command === 'pipeline') ? { installerFile: outPath } : {}),
  };
}

function summarize(r: PipelineResult): string[] {
  const lines = [`job ${r.jobId}: ${r.stages.length ? r.stages.join(' > ') : 'nada a fazer'}`];
  if (r.translation) lines.push(`tradução: ${r.translation.translated} lote(s) novos, ${r.translation.resumed} retomados, ${r.translation.cacheHits} do cache`);
  if (r.review) lines.push(`revisão (${r.review.reviewer}): ${r.review.reviewed} segmento(s), ${r.review.flagged} com sugestão de correção`);
  if (r.validation) lines.push(`validação: ${r.validation.issues} problema(s), ${r.validation.blocked} bloqueado(s)`);
  if (r.artifacts.patchFile) lines.push(`patch: ${r.artifacts.patchFile}`);
  if (r.artifacts.installerFile) lines.push(`instalador: ${r.artifacts.installerFile}`);
  return lines;
}

async function runPipelineCommand(command: string, args: Args, io: CliIo, out: Output, signal: AbortSignal): Promise<number> {
  const [stageFrom, stageTo] = STAGE_COMMANDS[command] ?? ['extract', 'installer'];
  const target = await resolveTarget(args, io, { inspectFallback: true });
  if (!target) return out.usage(command, `${command} exige -p <projeto|jogo>`);
  const rt = openRuntime(args, io, resolve(io.cwd, args.str('db') ?? join(target.projectDir, '.babelforge', 'babelforge.db')));
  try {
    const opts = { signal, onEvent: (e: PipelineEvent) => out.event(e) };
    let result: Result<PipelineResult>;
    if (args.flag('resume')) {
      const wanted = args.str('job');
      const job = wanted ? rt.pipeline.jobs.get(wanted) : rt.pipeline.jobs.list(target.projectDir).find((j) => j.status !== 'completed');
      if (!job) return out.fail(command, { code: 'WORKSPACE_MISSING', message: wanted ? `job não encontrado: ${wanted}` : 'nenhum job para retomar neste projeto' });
      result = await rt.pipeline.resume(job.id, opts);
    } else {
      const isPipeline = command === 'pipeline';
      const to = isPipeline ? (args.stage('to') ?? 'installer') : stageTo;
      // Without a project yet, everything before the requested stage runs first.
      const from = target.existing ? (isPipeline ? (args.stage('from') ?? 'extract') : stageFrom) : 'inspect';
      result = await rt.pipeline.run(request(args, target, from, to), opts);
    }
    if (!result.ok) return out.fail(command, result.error);
    const lines = summarize(result.value);
    // validate/review: no modo texto lista os problemas (o --json já aponta o arquivo em artifacts).
    if ((command === 'validate' || command === 'review') && result.value.validation?.issues) lines.push(...issueLines(result.value.projectDir));
    return out.ok(command, result.value, lines);
  } finally {
    rt.close();
  }
}

const MAX_ISSUE_LINES = 50;

function issueLines(projectDir: string): string[] {
  let issues: ValidationIssue[];
  try {
    issues = (JSON.parse(readFileSync(join(projectDir, '.babelforge', 'validation.json'), 'utf8')) as { issues: ValidationIssue[] }).issues;
  } catch {
    return [];
  }
  const lines = issues.slice(0, MAX_ISSUE_LINES).flatMap((i) => [
    `  [${i.severity}] ${i.rule} ${i.segmentId}: ${i.message}`,
    ...(i.suggestion ? [`      sugestão: ${i.suggestion}`] : []),
  ]);
  if (issues.length > MAX_ISSUE_LINES) lines.push(`  ... e mais ${issues.length - MAX_ISSUE_LINES} (use --json ou abra .babelforge/validation.json)`);
  return lines;
}

async function runInspect(args: Args, io: CliIo, out: Output, signal: AbortSignal): Promise<number> {
  const target = await resolveTarget(args, io, { inspectFallback: true });
  if (!target?.gamePath) return out.usage('inspect', 'inspect exige <pasta do jogo>');
  const rt = createRuntime({ dbPath: ':memory:', logLevel: args.flag('verbose') ? 'info' : 'warn' });
  try {
    const r = await rt.pipeline.inspect(target.gamePath, signal);
    if (!r.ok) return out.fail('inspect', r.error);
    const { game, detections, adapterId, report } = r.value;
    return out.ok('inspect', r.value, [
      `${game.title} (${game.installDir})`,
      `engine: ${detections[0]?.engine} (confiança ${detections[0]?.confidence})`,
      `adapter: ${adapterId}  nível: ${report.level}  estratégia: ${report.strategy}`,
      `estimativa: ${report.estimatedSegments ?? '?'} segmento(s), ${report.estimatedChars ?? '?'} caractere(s)`,
      ...report.warnings.map((w) => `aviso: ${w}`),
    ]);
  } finally {
    rt.close();
  }
}

async function runScan(args: Args, io: CliIo, out: Output, signal: AbortSignal): Promise<number> {
  const store = args.str('store');
  const path = args.str('path') ?? args.positionals[0];
  if (store !== undefined && store !== 'manual' && path === undefined) {
    return out.usage('scan', `scanner "${store}" ainda não disponível; use --path <pasta> (manual)`);
  }
  const rt = createRuntime({ dbPath: ':memory:', logLevel: 'warn' });
  try {
    const r = await rt.pipeline.scan(path === undefined ? undefined : resolve(io.cwd, path), signal);
    if (!r.ok) return out.fail('scan', r.error);
    return out.ok('scan', { games: r.value }, r.value.length ? r.value.map((g) => `${g.id}  ${g.title}  ${g.installDir}`) : ['nenhum jogo encontrado (use --path <pasta>)']);
  } finally {
    rt.close();
  }
}

async function runJobs(args: Args, io: CliIo, out: Output): Promise<number> {
  const target = await resolveTarget(args, io, { inspectFallback: false, positional: false });
  const dbPath = resolve(io.cwd, args.str('db') ?? join(target?.projectDir ?? resolve(io.cwd), '.babelforge', 'babelforge.db'));
  if (!existsSync(dbPath)) return out.ok('jobs', { jobs: [] }, ['nenhum job']);
  const rt = openRuntime(args, io, dbPath);
  try {
    const id = args.positionals[0];
    if (id) {
      const job = rt.pipeline.jobs.get(id);
      return job ? out.ok('jobs', { job }, [`${job.id}  ${job.status}@${job.stage}  ${Math.round(job.progress * 100)}%`, ...(job.error ? [`erro [${job.error.code}]: ${job.error.message}`] : [])]) : out.fail('jobs', { code: 'WORKSPACE_MISSING', message: `job não encontrado: ${id}` });
    }
    const jobs = rt.pipeline.jobs.list(target?.projectDir);
    return out.ok('jobs', { jobs }, jobs.length ? jobs.map((j) => `${j.id}  ${j.status}@${j.stage}  ${Math.round(j.progress * 100)}%  ${j.projectDir}`) : ['nenhum job']);
  } finally {
    rt.close();
  }
}

async function runGlossary(args: Args, io: CliIo, out: Output, signal: AbortSignal): Promise<number> {
  const sub = args.positionals[0] ?? 'list';
  // suggest aceita a pasta do jogo (cria o projeto em --work); list/accept exigem projeto existente.
  const target = await resolveTarget(args, io, { inspectFallback: true, positional: false });
  if (!target || (!target.existing && (sub !== 'suggest' || !target.gamePath))) {
    return out.usage('glossary', 'glossary exige -p <projeto> (ou a pasta do jogo, no suggest)');
  }
  const { projectDir } = target;
  const rt = openRuntime(args, io, ':memory:');
  try {
    const g = rt.pipeline.glossary;
    const show = (e: GlossaryEntry): string =>
      `${e.term} -> ${e.translation ?? '(não traduzir)'}  [${e.kind}]${e.notes ? `  ${e.notes}` : ''}`;
    if (sub === 'list') {
      const r = await g.list(projectDir);
      if (!r.ok) return out.fail('glossary', r.error);
      return out.ok('glossary', r.value, [
        `glossário (${r.value.glossary.length}):`,
        ...r.value.glossary.map((e) => `  ${show(e)}`),
        ...(r.value.suggestions.length ? [`sugestões pendentes de ${r.value.suggestedBy} (${r.value.suggestions.length}):`, ...r.value.suggestions.map((e) => `  ${show(e)}`)] : []),
      ]);
    }
    if (sub === 'suggest') {
      const provider = args.str('provider');
      if (!provider) return out.usage('glossary', 'glossary suggest exige --provider <id>');
      // O glossário vem antes da tradução: extrai os textos se preciso (incremental).
      const extracted = await rt.pipeline.run(
        target.existing ? { projectDir, from: 'extract', to: 'extract' } : request(args, target, 'inspect', 'extract'),
        { signal },
      );
      if (!extracted.ok) return out.fail('glossary', extracted.error);
      const r = await g.suggest(projectDir, provider, signal);
      if (!r.ok) return out.fail('glossary', r.error);
      return out.ok('glossary', r.value, [
        `${r.value.candidates} candidato(s) enviados; ${r.value.suggestions.length} sugestão(ões):`,
        ...r.value.suggestions.map((e) => `  ${show(e)}`),
        'nada entrou no glossário ainda: revise e rode `bf glossary accept -p <proj> --all` ou `--term <termo>`',
      ]);
    }
    if (sub === 'accept') {
      const terms = args.list('term');
      if (!args.flag('all') && terms.length === 0) return out.usage('glossary', 'glossary accept exige --all ou --term <termo>');
      const r = await g.accept(projectDir, args.flag('all') ? undefined : terms);
      if (!r.ok) return out.fail('glossary', r.error);
      return out.ok('glossary', r.value, [`${r.value.added.length} termo(s) adicionados; ${r.value.remaining} sugestão(ões) pendentes`]);
    }
    return out.usage('glossary', `subcomando desconhecido: ${sub} (list|suggest|accept)`);
  } finally {
    rt.close();
  }
}

/** Runs one invocation and returns the process exit code. Never throws. */
export async function runCli(argv: readonly string[], io: CliIo, signal: AbortSignal = new AbortController().signal): Promise<number> {
  const wantsJson = argv.includes('--json');
  let args: Args;
  try {
    args = parse(argv);
  } catch (e) {
    return new Output(io, wantsJson).usage('bf', (e as Error).message);
  }
  const out = new Output(io, args.flag('json'));
  const command = args.command;
  if (args.flag('help') || command === undefined || command === 'help') {
    io.stdout(HELP);
    return command === undefined && !args.flag('help') ? EXIT.usage : EXIT.ok;
  }
  try {
    switch (command) {
      case 'scan': return await runScan(args, io, out, signal);
      case 'inspect': return await runInspect(args, io, out, signal);
      case 'jobs': return await runJobs(args, io, out);
      case 'glossary': return await runGlossary(args, io, out, signal);
      case 'pipeline':
      case 'extract':
      case 'translate':
      case 'review':
      case 'validate':
      case 'build':
      case 'patch':
      case 'installer':
        return await runPipelineCommand(command, args, io, out, signal);
      default:
        return out.usage(command, `comando desconhecido: ${command}`);
    }
  } catch (e) {
    if (e instanceof UsageError) return out.usage(command, e.message);
    return out.fail(command, { code: 'BUILD_FAILED', message: `erro interno: ${(e as Error).message}` }, EXIT.internal);
  }
}
