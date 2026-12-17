import type { SegmentContext } from '@babelforge/contracts';

export type Encoding = NonNullable<SegmentContext['targetEncoding']>;
const cp = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';

export function encodeText(text: string, encoding: Encoding): Buffer {
  if (encoding !== 'windows-1252') return Buffer.from(text, encoding === 'utf-16le' ? 'utf16le' : 'utf8');
  const result = Buffer.alloc(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 128 || (c >= 160 && c < 256)) result[i] = c;
    else {
      const pos = cp.indexOf(text[i]!);
      if (pos < 0) throw new Error('Text cannot be represented in Windows-1252.');
      result[i] = pos + 128;
    }
  }
  return result;
}

export function readText(bytes: Buffer, ascii: Encoding = 'windows-1252') {
  const wide = bytes[0] === 255 && bytes[1] === 254;
  const utf8 = bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191;
  const bom = bytes.subarray(0, wide ? 2 : utf8 ? 3 : 0);
  const body = bytes.subarray(bom.length);
  let encoding: Encoding;
  let text: string;
  if (ascii === 'utf-16le' && !utf8) {
    encoding = 'utf-16le';
    text = new TextDecoder('utf-16le', { fatal: true, ignoreBOM: true }).decode(body);
  } else if (wide || utf8 || (!body.includes(0) && body.some(b => b > 127))) {
    encoding = wide ? 'utf-16le' : 'utf-8';
    try {
      text = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(body);
    } catch (error) {
      if (wide || utf8) throw error;
      encoding = 'windows-1252';
      text = body.toString('latin1').replace(/[\u0080-\u009f]/gu, ch => cp[ch.charCodeAt(0) - 128]!);
    }
  } else {
    encoding = body[1] === 0 && body[3] === 0 ? 'utf-16le' : ascii;
    text = new TextDecoder(encoding, { fatal: true }).decode(body);
  }
  if (text.includes('\0')) throw new Error('Unexpected binary data in a text document.');
  return { text, encoding, encode: (next: string) => next === text ? bytes : Buffer.concat([bom, encodeText(next, encoding)]) };
}

/** BioShock stores a sequence of NUL-terminated names followed by an unsigned byte count and raw data.
 * Names are never materialized as paths. Keep the exact name bytes of every original member. */
export interface Member {
  name: string;
  header: Buffer;
  data: Buffer;
  compact?: boolean;
}

/** BioShock 2 uses Unreal compact indices (six initial bits, then seven)
 * and UTF-16 code-unit counts that include the final NUL. */
function countBytes(value: number): Buffer {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0x7fffffff) throw new Error('Invalid Unreal length.');
  const parts = [value < 64 ? value : 64 | (value & 63)];
  for (value >>>= 6; value > 0; value >>>= 7) parts.push(value < 128 ? value : 128 | (value & 127));
  return Buffer.from(parts);
}

/** Record lengths, encodings, terminators and boundaries must validate
 * through EOF. Different bundles in one game can use different layouts. */
export function unpack(bytes: Buffer, compact?: boolean): Member[] {
  if (compact !== undefined) return readMembers(bytes, compact);
  try {
    return readMembers(bytes, false);
  } catch (error) {
    try { return readMembers(bytes, true); } catch { throw error; }
  }
}

function readMembers(bytes: Buffer, compact: boolean): Member[] {
  const entries: Member[] = [];
  const names = new Set<string>();
  let pos = 0;
  function count() {
    const start = pos;
    const b = bytes.readUInt8(pos++);
    if (b & 128) throw new Error('Negative archive length.');
    let value = b & 63, more = b & 64;
    for (let shift = 6; more; shift += 7) {
      if (shift > 27) throw new Error('Archive length overflow.');
      const next = bytes.readUInt8(pos++);
      value += (next & 127) * 2 ** shift;
      more = next & 128;
    }
    if (!countBytes(value).equals(bytes.subarray(start, pos))) throw new Error('Noncanonical archive length.');
    return value;
  }
  while (pos < bytes.length) {
    const start = pos;
    const units = compact ? count() : bytes[pos++]!;
    const size = units * (compact || bytes[pos + 1] === 0 ? 2 : 1);
    const end = pos + size;
    if (units < 2 || units > 256 || end >= bytes.length || entries.length >= 8192) throw new Error('Invalid localization archive header.');
    const raw = bytes.toString(size === units ? 'latin1' : 'utf16le', pos, end);
    const name = raw.slice(0, -1);
    if (!raw.endsWith('\0') || /[\p{Cc}/\\:]/u.test(name) || names.has(name.toLowerCase())) {
      throw new Error('Invalid or duplicate localization archive member.');
    }
    names.add(name.toLowerCase());
    pos = end;
    const length = compact ? count() * 2 : bytes.readUInt32LE(pos);
    if (!compact) pos += 4;
    if (length > bytes.length - pos) throw new Error('Truncated localization archive member.');
    if (compact && (!length || bytes.readUInt16LE(pos + length - 2))) throw new Error('Missing UTF-16 terminator.');
    entries.push({ name, header: bytes.subarray(start, end), data: bytes.subarray(pos, pos + length - (compact ? 2 : 0)), compact });
    pos += length;
  }
  if (!entries.length) throw new Error('Empty localization archive.');
  return entries;
}

export function pack(entries: Member[]): Buffer {
  const parts: Buffer[] = [];
  for (const { header, data, compact } of entries) {
    if (compact) {
      parts.push(header, countBytes(data.length / 2 + 1), data, Buffer.alloc(2));
    } else {
      const length = Buffer.alloc(4);
      length.writeUInt32LE(data.length);
      parts.push(header, length, data);
    }
  }
  return Buffer.concat(parts);
}

export function newMember(name: string, data: Buffer, wide: boolean, compact = false): Member {
  if (!/^[\w.-]{1,240}$/u.test(name)) throw new Error('Invalid map localization name.');
  const length = compact ? countBytes(name.length + 1) : Buffer.from([name.length + 1]);
  return { name, data, compact, header: Buffer.concat([length, Buffer.from(name + '\0', wide || compact ? 'utf16le' : 'ascii')]) };
}
