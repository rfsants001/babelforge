import { sourceHash } from '@babelforge/adapter-kit';
import type { ExtractedSegment } from '@babelforge/contracts';

export interface TextSlot {
  segment: ExtractedSegment;
  line: number;
  literal: string;
  value: string;
}

const header = /^translate ([a-zA-Z_]\w*) ([a-zA-Z_]\w*):\s*$/;
const stringLine = /^\s*(old|new)\s+("(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*')\s*$/;
const say = /^\s*(?:([a-zA-Z_]\w*(?: [a-zA-Z_]\w*)*)\s+)?("(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*')\s*$/;
const allowedSay = /^(?!return$|jump$|call$|pause$|voice$|window$|play$|queue$|stop$|show$|hide$|scene$|with$|pass$|extend$)\w+$/;

function decode(literal: string): string | undefined {
  const value = literal.slice(1, -1);
  if (/\\(?![nrt"'\\])/u.test(value.replace(/\\\\/g, ''))) return undefined;
  const escapes = { n: '\n', r: '\r', t: '\t', '"': '"', "'": "'", '\\': '\\' };
  return value.replace(/\\([nrt"'\\])/g, (_, char: keyof typeof escapes) => escapes[char]);
}

/** Reads standard generated statements without evaluating .rpy code or rewriting its structure. */
export function readSlots(file: string, text: string, language: string): TextSlot[] {
  const lines = text.split(/(?<=\n)/u);
  const slots: TextSlot[] = [];
  let block: string | undefined;
  let sourceLiteral: string | undefined;
  let speaker: string | undefined;
  let prefix: string | undefined;
  const occurrences = new Map<string, number>();
  for (const [line, raw] of lines.entries()) {
    const value = raw.replace(/^\uFEFF/u, '').trimEnd();
    if (!value.trim() || value.startsWith('#')) continue;
    if (!/^\s/u.test(value)) {
      const match = value.match(header);
      block = match?.[1] === language ? match[2] : undefined;
      sourceLiteral = speaker = prefix = undefined;
      continue;
    }
    if (!block) continue;
    let target: string | undefined;
    if (block === 'strings') {
      const match = value.match(stringLine);
      if (match?.[1] === 'old') { sourceLiteral = match[2]; continue; }
      if (value.trimStart().startsWith('#')) continue;
      if (match?.[1] === 'new') target = match[2];
    } else if (value.trimStart().startsWith('#')) {
      const source = value.trimStart().slice(1).match(say);
      prefix = source?.[1];
      speaker = prefix?.split(' ')[0];
      sourceLiteral = !speaker || allowedSay.test(speaker) ? source?.[2] : undefined;
      continue;
    } else {
      const current = value.match(say);
      if (current?.[1] === prefix) target = current?.[2];
    }
    const source = sourceLiteral && decode(sourceLiteral);
    const decoded = target && decode(target);
    if (target && decoded !== undefined && source && /\p{L}/u.test(source)) {
      const key = block === 'strings' ? 'strings:' + sourceHash(source) : block;
      const occurrence = occurrences.get(key) ?? 0;
      occurrences.set(key, occurrence + 1);
      slots.push({
        segment: {
          id: 'renpy:' + file + '#' + key + ':' + occurrence, source,
          tokenProfile: 'renpy',
          context: {
            file, key, ...(speaker ? { speaker } : {}),
            category: block === 'strings' ? 'menu' : 'dialogue',
          },
        },
        line, literal: target, value: decoded,
      });
    }
    sourceLiteral = undefined;
  }
  return slots;
}

export function encodeLiteral(value: string): string {
  if (/[\p{Cc}\p{Cs}]/u.test(value.replace(/[\r\n\t]/g, ''))) {
    throw new Error('Ren’Py text contains an invalid control character.');
  }
  return JSON.stringify(value);
}
