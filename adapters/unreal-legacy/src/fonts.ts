import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { deflateSync } from 'node:zlib';
import { movieBody, movieTags, rectSize } from './movie.js';

interface Glyph {
  shape: Buffer;
  advance: Buffer;
  bounds: Buffer;
}

// Only DefineFont2 with Unicode codes and complete layout tables. The
// offset width can differ between two subsets of exactly the same font.
function readFont(tag: Buffer) {
  const flags = tag.readUInt8(2);
  if ((flags & 0xc4) !== 0x84) return;
  const endName = 5 + tag.readUInt8(4);
  const name = tag.toString('latin1', 5, endName).replace(/\0+$/, '');
  const n = tag.readUInt16LE(endName);
  if (!name || n < 2 || n > 4096) return;
  const base = endName + 2;
  const width = flags & 8 ? 4 : 2;
  const offset = (i: number) => base + tag.readUIntLE(base + i * width, width);
  const table = offset(n);
  if (offset(0) !== base + (n + 1) * width || table >= tag.length) return;
  const layout = table + n * 2;
  const metrics = tag.subarray(layout, layout + 6);
  const family = [name, flags & ~8, tag[3], metrics.toString('hex')].join('/');
  const glyphs = new Map<number, Glyph>();
  let pos = layout + 6 + n * 2;
  for (let i = 0; i < n; i++) {
    const code = tag.readUInt16LE(table + i * 2);
    const start = offset(i), end = offset(i + 1);
    if (glyphs.has(code) || start >= end || end > table) return;
    const next = pos + rectSize(tag, pos);
    const advance = layout + 6 + i * 2;
    glyphs.set(code, {
      shape: tag.subarray(start, end),
      advance: tag.subarray(advance, advance + 2),
      bounds: tag.subarray(pos, next),
    });
    pos = next;
  }
  const pairs = tag.subarray(pos);
  if (pairs.length !== 2 + 6 * pairs.readUInt16LE(0)) return;
  return { family, glyphs, width, metrics, header: tag.subarray(0, endName), pairs };
}

type Font = NonNullable<ReturnType<typeof readFont>>;

function append(font: Font, extra: Map<number, Glyph>): Buffer | undefined {
  // Keep every existing glyph index stable for DefineText records.
  const rows = [...font.glyphs, ...extra];
  const n = rows.length;
  const { width } = font;
  const codes = Buffer.alloc(n * 2);
  const table = Buffer.alloc(2 + (n + 1) * width);
  table.writeUInt16LE(n, 0);
  let offset = table.length - 2;
  for (const [i, [code, glyph]] of rows.entries()) {
    codes.writeUInt16LE(code, i * 2);
    table.writeUIntLE(offset, 2 + width * i, width);
    offset += glyph.shape.length;
    if (width === 2 && offset > 0xffff) return;
  }
  table.writeUIntLE(offset, 2 + width * n, width);
  const body = Buffer.concat([
    font.header, table, ...rows.map(([, g]) => g.shape), codes, font.metrics,
    ...rows.map(([, g]) => g.advance), ...rows.map(([, g]) => g.bounds), font.pairs,
  ]);
  const header = Buffer.alloc(6);
  header.writeUInt16LE((48 << 6) | 63);
  header.writeUInt32LE(body.length, 2);
  return Buffer.concat([header, body]);
}

function extraGlyphs(font: Font, candidates: Font[], wanted: Set<string>) {
  const extra = new Map<number, Glyph>();
  // A small ASCII-only decorative subset is not a localization font.
  if (!font.glyphs.has(0xc9) && !font.glyphs.has(0xe9)) return extra;
  for (const ch of wanted) {
    const code = ch.charCodeAt(0);
    const base = ch.normalize('NFD').charCodeAt(0);
    if (font.glyphs.has(code) || base === code) continue;
    const original = font.glyphs.get(base);
    if (!original) continue;
    for (const donor of candidates) {
      if (font.family !== donor.family) continue;
      const plain = donor.glyphs.get(base);
      const glyph = donor.glyphs.get(code);
      if (!glyph || !plain || !plain.shape.equals(original.shape) ||
          !plain.advance.equals(original.advance) || !plain.bounds.equals(original.bounds)) continue;
      extra.set(code, glyph);
      break;
    }
  }
  return extra;
}

/** Supplement missing Latin accents using only matching font subsets from
 * this installation. No external fonts, script changes or global fallback. */
export async function menuFonts(
  movies: { file: string; path: string }[], labels: Map<string, Set<string>>, signal: AbortSignal,
) {
  const outputs = new Map<string, Buffer>();
  const sources: Font[] = [];
  const pending = [];
  if (!labels.size) return outputs;
  let budget = 128 * 1024 * 1024;
  let glyphBudget = 200_000;
  for (const { file, path } of movies) {
    signal.throwIfAborted();
    if (budget <= 0 || glyphBudget <= 0) break;
    try {
      if ((await stat(path)).size > Math.min(budget, 32 * 1024 * 1024)) continue;
      const bytes = await readFile(path);
      if (bytes.readUInt32LE(4) > budget) continue;
      const body = movieBody(bytes);
      budget -= body.length;
      const fonts = [];
      let count = 0;
      for (const tag of movieTags(body)) {
        if (++count > 500_000 || glyphBudget <= 0) break;
        if (tag.type !== 48) continue;
        const font = readFont(body.subarray(tag.pos, tag.end));
        if (font) {
          glyphBudget -= font.glyphs.size;
          fonts.push({ ...tag, font });
        }
      }
      sources.push(...fonts.map(f => f.font));
      const wanted = labels.get(basename(file).slice(0, -4).toLowerCase());
      if (wanted && fonts.length) pending.push({ file, bytes, body, fonts, wanted });
    } catch {
      // Unsupported or damaged optional resources must never be rewritten.
      continue;
    }
  }
  for (const { file, bytes, body, fonts, wanted } of pending) {
    signal.throwIfAborted();
    const parts: Buffer[] = [];
    let at = 0;
    for (const { from, end, font } of fonts) {
      const extra = extraGlyphs(font, sources, wanted);
      if (!extra.size) continue;
      const replacement = append(font, extra);
      if (!replacement) continue;
      parts.push(body.subarray(at, from), replacement);
      at = end;
    }
    if (at) {
      parts.push(body.subarray(at));
      const next = Buffer.concat(parts);
      const header = Buffer.from(bytes.subarray(0, 8));
      header.writeUInt32LE(8 + next.length, 4);
      outputs.set(file, Buffer.concat([header, bytes[0] === 67 ? deflateSync(next) : next]));
    }
  }
  return outputs;
}
