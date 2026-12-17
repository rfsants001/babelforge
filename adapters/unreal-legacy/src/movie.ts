import { inflateSync } from 'node:zlib';

export interface Label { section: string; key: string; value: string }

export function rectSize(data: Buffer, offset: number) {
  return Math.ceil((5 + (data.readUInt8(offset) >>> 3) * 4) / 8);
}

export function movieBody(bytes: Buffer) {
  const signature = bytes.toString('ascii', 0, 3);
  const size = bytes.readUInt32LE(4);
  if (!/^[CF]WS$/.test(signature) || size < 14 || size > 64 * 1024 * 1024) throw new Error('Unknown Flash movie');
  const data = signature === 'CWS' ? inflateSync(bytes.subarray(8), { maxOutputLength: size - 8 }) : bytes.subarray(8);
  if (data.length !== size - 8) throw new Error('Incorrect Flash movie length');
  return data;
}

export function* movieTags(data: Buffer, start = rectSize(data, 0) + 4, end = data.length) {
  for (let pos = start; pos < end;) {
    const header = data.readUInt16LE(pos);
    const from = pos;
    pos += 2;
    const type = header >>> 6;
    let length = header & 63;
    if (length === 63) { length = data.readUInt32LE(pos); pos += 4; }
    if (pos + length > end) throw new Error('Truncated Flash tag');
    if (!type) return;
    yield { type, from, pos, end: pos + length };
    pos += length;
  }
}

/** Read DefineEditText (37) and enclosing sprites (39). Keep scripts opaque. */
export function movieLabels(section: string, bytes: Buffer): Label[] {
  const data = movieBody(bytes);
  const result: Label[] = [];
  const label = (tag: Buffer) => {
    let at = 2 + rectSize(tag, 2);
    const flags = tag.readUInt16BE(at);
    at += 2;
    if (!(flags & 0x8000)) return;
    const string = () => {
      const end = tag.indexOf(0, at);
      if (end < at) throw new Error('Missing Flash field terminator');
      const text = tag.toString('utf8', at, end);
      at = end + 1;
      return text;
    };
    if (flags & 0x100) at += 2;
    if (flags & 0x80) string();
    if (flags & 0x100) at += 2;
    if (flags & 0x400) at += 4;
    if (flags & 0x200) at += 2;
    if (flags & 0x20) at += 9;
    const key = string();
    const value = string();
    if (at !== tag.length || !/^[\w.-]{1,160}$/.test(key) || !/\p{L}/u.test(value) || /[\uFFFD\p{Cc}]/u.test(value)) return;
    if (/^(?:instance\d+|textField\d*|var\d*)$/i.test(key) || /^(?:[xX]{2,}|[a-z]+_?\d{2,}|[A-Za-z_0-9]+(?:\.[a-z_0-9]+)+)$/i.test(value)) return;
    result.push({ section, key, value: value.trim() });
  };
  let count = 0;
  function visit(start: number, end: number, depth: number) {
    if (depth > 20) throw new Error('Nested sprite limit');
    for (const tag of movieTags(data, start, end)) {
      if (++count > 500_000) throw new Error('Flash tag limit');
      if (tag.type === 37) label(data.subarray(tag.pos, tag.end));
      if (tag.type === 39) visit(tag.pos + 4, tag.end, depth + 1);
    }
  }
  visit(rectSize(data, 0) + 4, data.length, 0);
  return result;
}
