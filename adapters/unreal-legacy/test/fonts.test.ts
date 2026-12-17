import { deflateSync } from 'node:zlib';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { menuFonts } from '../src/fonts.js';
import { movieBody, movieTags } from '../src/movie.js';

// Synthetic table with just enough structure to exercise the offset rebuild.
function movie(codes: string, compressed = false, shape = 1, width = 2) {
  const n = codes.length;
  const offsets = Buffer.alloc((n + 1) * width);
  for (let i = 0; i <= n; i++) offsets.writeUIntLE(offsets.length + 2 * i, i * width, width);
  const font = Buffer.concat([
    Buffer.from([1, 0, width === 4 ? 141 : 133, 0, 5]), Buffer.from('Orbit'),
    Buffer.from([n, 0]), offsets, Buffer.alloc(n * 2, shape),
    Buffer.from(codes, 'utf16le'), Buffer.alloc(6, 1), Buffer.alloc(2 * n, 2),
    Buffer.alloc(n), Buffer.alloc(2),
  ]);
  const tag = Buffer.alloc(6);
  tag.writeUInt16LE((48 << 6) | 63);
  tag.writeUInt32LE(font.length, 2);
  const body = Buffer.concat([Buffer.alloc(5), tag, font, Buffer.from([0x01, 0x03, 42, 0, 0])]);
  const header = Buffer.from([compressed ? 67 : 70, 87, 83, 7, 0, 0, 0, 0]);
  header.writeUInt32LE(body.length + 8, 4);
  return Buffer.concat([header, compressed ? deflateSync(body) : body]);
}

it.each([true, false])('adds only missing requested accents and preserves original indexes and other tags (compressed %s)', async compressed => {
  const dir = await mkdtemp(join(tmpdir(), 'bf-font-'));
  try {
    const file = 'FlashMovies/Screen.swf';
    const target = { file, path: join(dir, 'Screen.swf') };
    const donor = { file: 'Other.swf', path: join(dir, 'Other.swf') };
    const wanted = new Map([['screen', new Set(['Õ', 'É'])]]);
    const render = () => menuFonts([target, donor], wanted, new AbortController().signal);
    const original = movie('AOÉ', compressed);
    await writeFile(target.path, original);
    await writeFile(donor.path, movie('AOÉÕÃ', false, 2));
    expect((await render()).size).toBe(0);
    await writeFile(donor.path, movie('AOÉÕÃ', false, 1, 4));
    const output = await render();
    expect([...output.keys()]).toEqual([file]);
    expect(await readFile(target.path)).toEqual(original);
    const body = movieBody(output.get(file)!);
    const tags = [...movieTags(body)];
    expect(tags.map(t => t.type)).toEqual([48, 12]);
    expect(body[tags[1]!.pos]).toBe(42);
    const font = body.subarray(tags[0]!.pos, tags[0]!.end);
    expect(font.readUInt16LE(10)).toBe(4);
    const table = 12 + font.readUInt16LE(12 + 4 * 2);
    expect(font.toString('utf16le', table, table + 8)).toBe('AOÉÕ');
    await writeFile(target.path, output.get(file)!);
    expect((await render()).size).toBe(0);
    await writeFile(target.path, original.subarray(0, -1));
    expect((await render()).size).toBe(0);
    const controller = new AbortController();
    controller.abort();
    await expect(menuFonts([target], wanted, controller.signal)).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
