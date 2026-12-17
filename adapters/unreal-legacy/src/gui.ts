import { fields } from './strings.js';
import { readText, unpack, type Member } from './archive.js';

// Some localized menus look up a caption on the host screen, while the
// English bundle only defines it on the child panel. Read keys, never values,
// from other installed locales. Omit ambiguous, missing or existing slots.
export function guiLocations(bundle: Buffer): Set<string> {
  const result = new Set<string>();
  const gui = unpack(bundle).find(m => /^gui\.[a-z]{3}$/i.test(m.name));
  if (!gui) return result;
  const { text } = readText(gui.data, gui.compact ? 'utf-16le' : 'windows-1252');
  for (const { section, key } of fields(text)) {
    if (/^[\w.-]+$/.test(section) && /^[\w.-]+$/.test(key)) result.add((section + '/' + key).toLowerCase());
  }
  return result;
}

export function mirrorCaptions(original: Member, translated: Member, layouts: Set<string>[]) {
  if (layouts.length < 2 || original.data.equals(translated.data)) return;
  const encoding = original.compact ? 'utf-16le' : 'windows-1252';
  const source = readText(original.data, encoding).text;
  const output = readText(translated.data, encoding);
  const old = new Map<string, string | null>();
  const present = new Set<string>();
  for (const f of fields(source)) {
    const key = f.key.toLowerCase();
    old.set(key, old.has(key) ? null : source.slice(f.start, f.end));
    present.add(f.section.toLowerCase() + '/' + key);
  }
  const changed = new Map<string, string>();
  for (const f of fields(output.text)) {
    const key = f.key.toLowerCase();
    const value = output.text.slice(f.start, f.end);
    if (old.get(key) && old.get(key) !== value && value) changed.set(key, f.key + '=' + value);
  }
  const counts = new Map<string, number>();
  for (const layout of layouts) {
    for (const slot of layout) if (!present.has(slot)) counts.set(slot, (counts.get(slot) ?? 0) + 1);
  }
  const additions = new Map<string, string[]>();
  for (const [slot, count] of counts) {
    if (count < 2) continue;
    const [section, key] = slot.split('/');
    const line = changed.get(key!);
    if (!line) continue;
    const list = additions.get(section!) ?? [];
    list.push(line);
    additions.set(section!, list);
  }
  const next = output.text.replace(/^\[([\w.-]+)\][ \t]*(?:\r?\n|$)/gm, (header, name: string) => {
    const key = name.toLowerCase();
    const lines = additions.get(key);
    if (!lines) return header;
    additions.delete(key);
    const eol = header.endsWith('\r\n') ? '\r\n' : '\n';
    return header.trimEnd() + eol + lines.join(eol) + eol;
  });
  translated.data = output.encode(next);
}
