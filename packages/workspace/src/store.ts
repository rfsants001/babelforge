import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { SegmentSchema, type Segment } from '@babelforge/contracts';
import { sourceHash } from './build.js';
import { extractProtectedTokens } from './tokens.js';

export class SegmentFileError extends Error {
  constructor(
    readonly file: string,
    readonly line: number,
    detail: string,
  ) {
    super(`${file}:${line}: ${detail}`);
    this.name = 'SegmentFileError';
  }
}

/**
 * Lê um JSONL de segmentos em stream (readline). Cada linha é validada pelo schema;
 * erro cita o número da linha. `sourceHash`/`protectedTokens` do arquivo são
 * descartados e recalculados da fonte.
 */
export async function* readSegments(file: string): AsyncIterable<Segment> {
  const stream = createReadStream(file, { encoding: 'utf8' });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let n = 0;
  try {
    for await (const raw of rl) {
      n++;
      if (raw.trim() === '') continue;
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch (e) {
        throw new SegmentFileError(file, n, `invalid JSON (${(e as Error).message})`);
      }
      const parsed = SegmentSchema.safeParse(json);
      if (!parsed.success) {
        throw new SegmentFileError(
          file,
          n,
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
        );
      }
      const seg = parsed.data;
      yield {
        ...seg,
        sourceHash: sourceHash(seg.source),
        protectedTokens: extractProtectedTokens(seg.source, seg.tokenProfile),
      };
    }
  } finally {
    rl.close();
    stream.destroy();
  }
}

/** Atalho: lê tudo para um array. */
export async function readAllSegments(file: string): Promise<Segment[]> {
  const out: Segment[] = [];
  for await (const s of readSegments(file)) out.push(s);
  return out;
}

/** Grava JSONL de forma atômica: `.tmp` no mesmo diretório + fsync + rename. Termina com `\n`. */
export async function writeSegments(
  file: string,
  segments: Iterable<Segment> | AsyncIterable<Segment>,
): Promise<void> {
  const tmp = `${file}.${randomUUID()}.tmp`;
  const fh = await open(tmp, 'wx');
  try {
    let chunk = '';
    for await (const seg of segments) {
      SegmentSchema.parse(seg);
      chunk += JSON.stringify(seg) + '\n';
      if (chunk.length >= 512 * 1024) {
        await fh.writeFile(chunk);
        chunk = '';
      }
    }
    if (chunk) await fh.writeFile(chunk);
    await fh.sync();
    await fh.close();
    await rename(tmp, file);
  } catch (e) {
    await fh.close().catch(() => undefined);
    await rm(tmp, { force: true });
    throw e;
  }
}

/** Write a complete new file before the atomic replacement. */
export async function atomicReplace(file: string, data: string | Uint8Array): Promise<void> {
  const temp = file + '.' + randomUUID() + '.tmp';
  const handle = await open(temp, 'wx');
  try {
    try { await handle.writeFile(data); await handle.sync(); }
    finally { await handle.close(); }
    await rename(temp, file);
  } finally { await rm(temp, { force: true }); }
}

export function decodeSegment(line: string): Segment {
  const parsed = SegmentSchema.parse(JSON.parse(line));
  return { ...parsed, sourceHash: sourceHash(parsed.source), protectedTokens: extractProtectedTokens(parsed.source, parsed.tokenProfile) };
}
