import { parseArgs } from 'node:util';
import { STAGES, type StageName } from '@babelforge/core';

/** Thrown for bad usage; `runCli` turns it into exit code 2. */
export class UsageError extends Error {}

export const OPTIONS = {
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  verbose: { type: 'boolean', short: 'v' },
  project: { type: 'string', short: 'p' },
  work: { type: 'string' },
  db: { type: 'string' },
  path: { type: 'string' },
  store: { type: 'string' },
  source: { type: 'string' },
  target: { type: 'string' },
  provider: { type: 'string' },
  reviewer: { type: 'string' },
  'reuse-from': { type: 'string' },
  'style-guide': { type: 'string' },
  term: { type: 'string', multiple: true },
  all: { type: 'boolean' },
  batch: { type: 'string' },
  retries: { type: 'string' },
  'base-url': { type: 'string' },
  model: { type: 'string' },
  'api-key-env': { type: 'string' },
  'timeout-ms': { type: 'string' },
  from: { type: 'string' },
  to: { type: 'string' },
  out: { type: 'string' },
  resume: { type: 'boolean' },
  job: { type: 'string' },
  anchor: { type: 'string' },
  author: { type: 'string', multiple: true },
  genpat: { type: 'string' },
  makensis: { type: 'string' },
  'patcher-exe': { type: 'string' },
  'patcher-bin': { type: 'string' },
} as const;

type Raw = Record<string, string | boolean | (string | boolean)[] | undefined>;

export class Args {
  constructor(
    readonly command: string | undefined,
    readonly positionals: string[],
    private readonly values: Raw,
  ) {}

  flag(name: string): boolean {
    return this.values[name] === true;
  }

  str(name: string): string | undefined {
    const v = this.values[name];
    if (v === undefined) return undefined;
    if (typeof v !== 'string') throw new UsageError(`--${name} precisa de um valor`);
    return v;
  }

  list(name: string): string[] {
    const v = this.values[name];
    if (v === undefined) return [];
    const arr = Array.isArray(v) ? v : [v];
    if (arr.some((x) => typeof x !== 'string')) throw new UsageError(`--${name} precisa de um valor`);
    return arr as string[];
  }

  int(name: string, min = 0): number | undefined {
    const v = this.str(name);
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isInteger(n) || n < min) throw new UsageError(`--${name} deve ser um inteiro >= ${min} (recebi "${v}")`);
    return n;
  }

  stage(name: string): StageName | undefined {
    const v = this.str(name);
    if (v === undefined) return undefined;
    if (!(STAGES as readonly string[]).includes(v)) throw new UsageError(`--${name}: estágio inválido "${v}" (${STAGES.join(', ')})`);
    return v as StageName;
  }
}

/** Permissive parsing (`--k v`, `--k=v`, `-k v`, options anywhere); unknown options are reported, never ignored. */
export function parse(argv: readonly string[]): Args {
  const { values, positionals } = parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: false });
  const unknown = Object.keys(values).filter((k) => !(k in OPTIONS));
  if (unknown.length > 0) throw new UsageError(`opção desconhecida: ${unknown.map((k) => `--${k}`).join(', ')}`);
  const [command, ...rest] = positionals;
  return new Args(command, rest, values as Raw);
}
