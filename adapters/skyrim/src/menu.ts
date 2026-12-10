const menuBOM = Buffer.from([0xff, 0xfe]);

interface MenuEntry {
  key: string;
  id: string;
  prefix: string;
  target: string;
  ending: string;
}

export interface MenuTable {
  entries: MenuEntry[];
  lines: (string | MenuEntry)[];
}

/** Reads the game's tab-separated UI dictionary, preserving the exact keys and line breaks. */
export function parseMenuTable(raw: Buffer): MenuTable {
  if (!raw.subarray(0, 2).equals(menuBOM)) throw new Error('Skyrim menu table must be UTF-16LE with BOM');
  const text = new TextDecoder('utf-16le', { fatal: true, ignoreBOM: true }).decode(raw.subarray(2));
  const rawLines = text.match(/[^\r\n]*(?:\r\n|\r|\n|$)/gu) ?? [];
  const occurrences = new Map<string, number>();
  const entries: MenuEntry[] = [];
  const lines = rawLines.map(line => {
    const match = /^(\$[^\t\r\n]+)(\t+)([^\r\n]*)(\r\n|\r|\n)?$/u.exec(line);
    if (!match) return line;
    const [, key, delimiter, target, ending = ''] = match;
    const count = (occurrences.get(key!) ?? 0) + 1;
    occurrences.set(key!, count);
    const entry = { key: key!, id: encodeURIComponent(key!) + ':' + count, prefix: key! + delimiter!, target: target!, ending };
    entries.push(entry);
    return entry;
  });
  return { entries, lines };
}

export function validateMenuTarget(target: string): string {
  if (target.includes('\u0000') || /[\t\r\n\uD800-\uDFFF]/u.test(target)) throw new Error('Skyrim menu labels do not allow tabs, line breaks, null characters or invalid Unicode.');
  return target;
}

export function writeMenuTable(table: MenuTable, replacements: ReadonlyMap<string, string>): Buffer {
  const body = table.lines.map(line => {
    if (typeof line === 'string') return line;
    const replacement = replacements.get(line.id);
    const target = replacement === undefined ? line.target : validateMenuTarget(replacement);
    return line.prefix + target + line.ending;
  }).join('');
  return Buffer.concat([menuBOM, Buffer.from(body, 'utf16le')]);
}
