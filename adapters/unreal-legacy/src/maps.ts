import { inflateSync } from 'node:zlib';
import { open, stat, type FileHandle } from 'node:fs/promises';
import { basename } from 'node:path';

// Vengeance UE2 packages. Read names and exports only. Never rewrite serial
// offsets, compiled scripts, textures, audio or the original map package.
interface Export {
  name: string;
  outer: number;
  offset: number;
  size: number;
}

export interface Property {
  pkg: string;
  object: string;
  key: string;
  value: string;
  array?: boolean;
}

const displayKey = /^(?:CreatorFriendlyName|RelevantLevel|Description|Entry|Subtitle|UseVerbText|FriendlyName|(?:Hacking(?:Success|Failure)|Used)FeedbackText\w*|CorpseString|DormantString|DeactivatedString|MessageText|FlavorDescription)$/i;
const identifier = /^[a-zA-Z0-9_][a-zA-Z0-9_ .-]{0,199}$/;

class Reader {
  constructor(readonly data: Buffer, public pos = 0) {}
  int(): number {
    const value = this.data.readInt32LE(this.pos);
    this.pos += 4;
    return value;
  }
  index(): number {
    const first = this.data.readUInt8(this.pos++);
    let value = first & 63;
    let next = first & 64;
    for (let shift = 6; next; shift += 7) {
      if (shift > 27) throw new Error('Invalid compact index');
      const byte = this.data.readUInt8(this.pos++);
      value += (byte & 127) * 2 ** shift;
      next = byte & 128;
    }
    return first & 128 ? -value : value;
  }
}

async function readBlock(file: FileHandle, offset: number, length: number): Promise<Buffer> {
  const data = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const result = await file.read(data, done, length - done, offset + done);
    if (!result.bytesRead) throw new Error('Incomplete map');
    done += result.bytesRead;
  }
  return data;
}

const CHUNK = 32768;

/** Vengeance stores the first 64 bytes verbatim. The offsets inside all
 * package tables address the uncompressed stream after that header. */
async function packageReader(file: FileHandle, size: number, header: Buffer, signal: AbortSignal) {
  const version = header.readUInt16LE(4);
  if (header.readUInt32LE() !== 0x9e2a83c1 || ![141, 142, 143].includes(version)) throw new Error('Unknown map format');
  if (!(header.readUInt32LE(8) & 0x20000)) {
    return { size, read: (start: number, count: number) => readBlock(file, start, count) };
  }
  const n = (await readBlock(file, 64, 4)).readUInt32LE();
  if (n < 1 || n > 65535 || 68 + n * 4 >= size) throw new Error('Invalid block count');
  const offsets = await readBlock(file, 68, n * 4);
  const at = (i: number) => i === n ? size : offsets.readUInt32LE(i * 4);
  const prefix = version === 143 ? 8 : 4;
  if (at(0) !== 68 + n * 4) throw new Error('Invalid block index');
  for (let i = 0; i < n; i++) {
    const bytes = at(i + 1) - at(i);
    if (bytes <= prefix || bytes > 2 * CHUNK) throw new Error('Invalid compressed block extent');
  }
  function inflate(raw: Buffer, last: boolean) {
    signal.throwIfAborted();
    if (raw.readUInt32LE() + prefix !== raw.length) throw new Error('Invalid compressed block size');
    const data = inflateSync(raw.subarray(prefix), { maxOutputLength: CHUNK });
    if ((!last && data.length !== CHUNK) || (prefix === 8 && data.length !== raw.readUInt32LE(4))) throw new Error('Invalid map block');
    return data;
  }
  const end = inflate(await readBlock(file, at(n - 1), size - at(n - 1)), true);
  const total = 64 + (n - 1) * CHUNK + end.length;
  return {
    size: total,
    async read(start: number, length: number) {
      if (start < 64 || length < 1 || start + length > total) throw new Error('Invalid map read range');
      const first = Math.floor((start - 64) / CHUNK);
      const until = Math.ceil((start + length - 64) / CHUNK);
      const compressed = await readBlock(file, at(first), at(until) - at(first));
      const bytes = Buffer.alloc(length);
      for (let i = first; i < until; i++) {
        const block = inflate(compressed.subarray(at(i) - at(first), at(i + 1) - at(first)), i === n - 1);
        const delta = 64 + i * CHUNK - start;
        block.copy(bytes, Math.max(0, delta), Math.max(0, -delta));
      }
      return bytes;
    },
  };
}

function tables(header: Buffer, tail: Buffer, wideFlags: boolean) {
  const base = header.readUInt32LE(16);
  const r = new Reader(tail);
  const names: string[] = [];
  const count = header.readUInt32LE(12);
  const exports = header.readUInt32LE(20);
  if (count > 500_000 || exports > 500_000) throw new Error('Map index exceeds limits');
  for (let i = 0; i < count; i++) {
    const units = Math.abs(r.index());
    if (!units || units > 1024 || r.pos + units * 2 > tail.length || tail.readUInt16LE(r.pos + units * 2 - 2)) {
      throw new Error('Invalid map name');
    }
    names.push(tail.toString('utf16le', r.pos, r.pos + units * 2 - 2));
    r.pos += units * 2 + (wideFlags ? 8 : 4);
  }
  if (r.pos + base !== header.readUInt32LE(32)) throw new Error('Unexpected map name table');
  r.pos = header.readUInt32LE(24) - base;
  const objects: Export[] = [];
  for (let i = 0; i < exports; i++) {
    r.index();
    r.index();
    const outer = r.int();
    if (wideFlags) r.int();
    const entry = names[r.index()];
    const suffix = wideFlags ? r.int() : 0;
    if (!entry || suffix < 0 || outer > exports) throw new Error('Invalid export name');
    r.pos += wideFlags ? 8 : 4;
    const size = r.index();
    const offset = size ? r.index() : 0;
    if (wideFlags) r.int();
    if (size < 0 || offset < 0 || size + offset > base) throw new Error('Invalid map export extent');
    objects.push({ name: suffix ? entry + '_' + (suffix - 1) : entry, outer, size, offset });
  }
  if (r.pos !== tail.length) throw new Error('Unknown export layout');
  return { names, objects };
}

function packageName(object: Export, objects: Export[], fallback: string): string | undefined {
  if (!object.outer) return fallback;
  for (let i = 0; i < 12; i++) {
    const parent = objects[object.outer - 1];
    if (!parent) return;
    if (!parent.outer) return parent.name;
    object = parent;
  }
  return;
}


/** These defaults are localized as an array. Keep item positions (including
 * empty elements) and omit every non-display field, including object links. */
function displayArray(bytes: Buffer, names: string[], journal: boolean) {
  const r = new Reader(bytes);
  const count = r.index();
  if (count < 1 || count > 10000 || count > bytes.length) return;
  const rows = [];
  function string() {
    const units = r.index();
    if (units === 0) return '""';
    const end = r.pos + Math.abs(units) * 2;
    if (end > bytes.length || bytes.readUInt16LE(end - 2)) throw new Error('Invalid string extent');
    const text = bytes.toString('utf16le', r.pos, end - 2).replaceAll('\u0097', '—');
    if (/[\p{Cc}\p{Cs}]/u.test(text)) throw new Error('Invalid string');
    r.pos = end;
    return '"' + text.replaceAll('"', '\\"') + '"';
  }
  for (let i = 0; i < count; i++) {
    if (journal) { rows.push(string()); continue; }
    const fields = [];
    for (let j = 0; ; j++) {
      if (j > 64) return;
      const name = names[r.index()];
      const suffix = r.int();
      if (!name || suffix) return;
      if (name === 'None') break;
      const tag = bytes.readUInt8(r.pos++);
      const type = tag & 15;

      if ((tag & 128 && type !== 3) || ![1, 2, 3, 4, 5, 6, 13].includes(type)) return;
      const code = (tag >>> 4) & 7;
      const width = code < 5 ? 0 : 1 << (code - 5);
      const size = width ? bytes.readUIntLE(r.pos, width) : [1, 2, 4, 12, 16][code]!;
      r.pos += width;
      if (type === 3) continue; // Boolean encoded in the tag, after its size field.
      const end = r.pos + size;
      if (end > bytes.length) return;
      if (type === 13 && /^(?:Text|Speaker|TextPC|ExtendedText|ResearchTipText)$/i.test(name)) {
        const value = string();
        if (r.pos !== end) return;
        if (value !== '""') fields.push(name + '=' + value);
      }
      r.pos = end;
    }
    rows.push('(' + fields.join(',') + ')');
  }
  if (r.pos !== bytes.length) return;
  return '(' + rows.join(',') + ')';
}

/** A StrProperty is a named tag, a byte extent, and a counted UTF-16 string.
 * All three bounds must agree inside a single export before a value is used. */
function properties(buf: Buffer, obj: Export, pkg: string, keys: Map<number, string>, result: Property[], wide: boolean, names: string[]) {
  const pad = wide ? 4 : 0;
  for (let pos = 1 + pad; pos + 6 < buf.length; pos++) {
    const tag = buf[pos]!;
    const array = tag === 0x59 || tag === 0x69 || tag === 0x79;
    if (!array && tag !== 0x5d && tag !== 0x6d && tag !== 0x7d) continue;
    if (wide && buf.readUInt32LE(pos - 4) !== 0) continue;
    let key: string | undefined;
    for (let width = 1; width <= 3 && width <= pos - pad; width++) {
      const start = pos - pad - width;
      if (width > 1 && !(buf[start]! & 64)) continue;
      const name = new Reader(buf, start);
      const id = name.index();
      if (name.pos === pos - pad && keys.has(id)) { key = keys.get(id); break; }
    }
    if (!key || (key === 'Description' && !/^(?:ShockDesignerClasses|LevelSpecific_)/i.test(pkg))) continue;
    const width = 1 << ((tag >>> 4) - 5);
    const size = buf.readUIntLE(pos + 1, width);
    const from = pos + 1 + width;
    const end = from + size;
    if (array) {
      if (end > buf.length || !/^(?:Entry|Subtitles|TrainingMessages|TrainingTips|ResearchLevels)$/i.test(key)) continue;
      try {
        const value = displayArray(buf.subarray(from, end), names, /^Entry$/i.test(key));
        if (!value) continue;
        result.push({ pkg, object: obj.name, key, value, array: true });
        pos = end - 1;
      } catch {
        // This byte sequence was not a complete display array.
      }
      continue;
    }
    if (size < 5 || size > 65536 || end > buf.length || buf.readUInt16LE(end - 2)) continue;
    const value = new Reader(buf, from);
    const length = Math.abs(value.index());
    if (value.pos + length * 2 !== end) continue;
    const text = buf.toString('utf16le', value.pos, end - 2);
    if (!/\p{L}/u.test(text) || /[\p{Cc}\p{Cs}]/u.test(text)) continue;
    result.push({ pkg, object: obj.name, key, value: text });
    if (result.length > 50000) throw new Error('Excessive localized property count');
    pos = end - 1;
  }
}

async function readMap(file: FileHandle, path: string, size: number, signal: AbortSignal) {
  const header = await readBlock(file, 0, 64);
  const reader = await packageReader(file, size, header, signal);
  size = reader.size;
  const base = header.readUInt32LE(16);
  if (base < 64 || size <= base || size - base > 32 * 1024 * 1024) throw new Error('Invalid map table offset');
  const tail = await reader.read(base, size - base);
  const wide = true;
  const { names, objects } = tables(header, tail, wide);
  const defaults = /\.u$/i.test(path);
  const keys = new Map<number, string>();
  names.forEach((key, i) => { if (displayKey.test(key) || (defaults && /^(?:Subtitles|TrainingMessages|TrainingTips|ResearchLevels)$/i.test(key))) keys.set(i, key); });
  const result: Property[] = [];
  if (!keys.size) return result;
  const fallback = basename(path).replace(/(?:(?:_int)?\.bsm|\.u)$/i, '');
  // Coalesce nearby ranges and skip large media exports instead of loading an entire level.
  let page = Buffer.alloc(0) as Buffer;
  let start = -1;
  for (const obj of [...objects].sort((a, b) => a.offset - b.offset)) {
    if (obj.size < 8 || obj.size > 1024 * 1024 || !identifier.test(obj.name)) continue;
    if (defaults && !/^(?:SubtitleManager(?:DLC)?|TrainingMessageManager|ResearchManager|ShockPlayer)$/.test(obj.name)) continue;
    const pkg = defaults ? fallback : packageName(obj, objects, fallback);
    if (!pkg || !identifier.test(pkg)) continue;
    signal.throwIfAborted();
    if (obj.offset + obj.size > start + page.length) {
      start = obj.offset;
      page = await reader.read(start, Math.min(base - start, 2 * 1024 * 1024));
    }
    properties(page.subarray(obj.offset - start, obj.offset - start + obj.size), obj, pkg, keys, result, wide, names);
  }
  return result;
}

// Repeated inspect/extract passes over the same installation must not re-scan
// gigabytes of unchanged levels. Only a bounded set of parsed strings is kept.
const cache = new Map<string, { stamp: string; values: Property[] }>();
export async function mapProperties(path: string, signal: AbortSignal): Promise<Property[]> {
  const info = await stat(path);
  const stamp = [info.ino, info.size, info.ctimeMs, info.mtimeMs].join(':');
  const old = cache.get(path);
  if (old?.stamp === stamp) return old.values;
  const file = await open(path, 'r');
  try {
    const values = await readMap(file, path, info.size, signal);
    if (cache.size >= 64) cache.delete(cache.keys().next().value!);
    cache.set(path, { stamp, values });
    return values;
  } finally {
    await file.close();
  }
}
