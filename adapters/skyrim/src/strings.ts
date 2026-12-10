const special = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';

// Classic localization tables use Windows-1252. Keep saved translations in Unicode.
export function prepareTableTarget(value: string): string {
  return value.normalize('NFC').replace(/\uFEFF/gu, '').replace(/[ĀāĒēĪīŌōŪūȲȳ]/gu, (letter) =>
    letter.normalize('NFD').charAt(0),
  );
}

function decode(bytes: Buffer): string {
  return bytes.toString('latin1').replace(/[\x80-\x9f]/g, (c) => special[c.charCodeAt(0) - 128]!);
}

function encode(value: string): Buffer {
  return Buffer.from(Array.from(value, (c) => {
    const code = c.codePointAt(0)!;
    const index = special.indexOf(c);
    if (index >= 0) return 128 + index;
    if (code !== 0 && (code < 128 || (code >= 160 && code <= 255))) return code;
    throw new Error(`Unsupported character in Skyrim Classic Windows-1252 files: U+${code.toString(16).toUpperCase().padStart(4, '0')}`);
  }));
}

export function parseTable(raw: Buffer, prefixed: boolean): Map<number, string> {
  const count = raw.readUInt32LE(0);
  const dataSize = raw.readUInt32LE(4);
  const start = 8 + count * 8;
  if (start + dataSize !== raw.length) throw new Error('Invalid Skyrim localization directory size');
  const items = new Map<number, string>();
  for (let i = 0; i < count; i++) {
    const id = raw.readUInt32LE(8 + i * 8);
    const offset = start + raw.readUInt32LE(12 + i * 8);
    if (items.has(id) || offset >= raw.length) throw new Error('Invalid Skyrim localization entry');
    const content = offset + (prefixed ? 4 : 0);
    const end = prefixed ? content + raw.readUInt32LE(offset) - 1 : raw.indexOf(0, offset);
    if (end < content || end >= raw.length || raw[end] !== 0 || raw.subarray(content, end).includes(0)) {
      throw new Error('Invalid Skyrim localization string length');
    }
    items.set(id, decode(raw.subarray(content, end)));
  }
  return items;
}

export function writeTable(items: ReadonlyMap<number, string>, prefixed: boolean): Buffer {
  const header = Buffer.alloc(8 + items.size * 8);
  header.writeUInt32LE(items.size, 0);
  const records: Buffer[] = [];
  let pos = 8;
  let offset = 0;
  for (const [id, value] of items) {
    const text = encode(value);
    const record = Buffer.alloc((prefixed ? 4 : 0) + text.length + 1);
    if (prefixed) record.writeUInt32LE(text.length + 1, 0);
    text.copy(record, prefixed ? 4 : 0);
    header.writeUInt32LE(id, pos);
    header.writeUInt32LE(offset, pos + 4);
    pos += 8;
    offset += record.length;
    records.push(record);
  }
  header.writeUInt32LE(offset, 4);
  return Buffer.concat([header, ...records]);
}
