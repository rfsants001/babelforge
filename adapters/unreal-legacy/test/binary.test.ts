import { deflateSync } from 'node:zlib';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mapProperties } from '../src/maps.js';
import { movieLabels } from '../src/movie.js';

const cat = Buffer.concat;
const bytes = (...items: number[]) => Buffer.from(items);
function int(n: number) {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
}
const index = (n: number) => n < 64 ? bytes(n) : bytes(64 | (n & 63), n >>> 6);
const wide = (s: string) => cat([index(s.length + 1), Buffer.from(s + '\0', 'utf16le')]);
function field(id: number, data: Buffer, type = 0x5d) {
  return cat([index(id), int(0), bytes(type, data.length), data]);
}
function pkg(version: number, compressed: boolean, object: string, data: Buffer) {
  const names = ['None', object, 'MessageText', 'Entry', 'Subtitles', 'Text', 'Audio'];
  const table = cat(names.map(name => cat([wide(name), int(0), int(0)])));
  const end = 64 + data.length + table.length;
  const entry = cat([bytes(0, 0), int(0), int(0), bytes(1), int(0), int(0), int(0), index(data.length), index(64), int(0)]);
  const header = cat([int(0x9e2a83c1), int(version), int(compressed ? 0x20000 : 0),
    int(names.length), int(64 + data.length), int(1), int(end), int(0), int(end), Buffer.alloc(28)]);
  const body = cat([data, table, entry]);
  if (!compressed) return cat([header, body]);
  const raw = deflateSync(body);
  return cat([header, int(1), int(72), int(raw.length), version === 143 ? int(body.length) : bytes(), raw]);
}

describe('Vengeance localization data', () => {
  let root: string;
  const signal = new AbortController().signal;
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'bf-legacy-')); });
  afterEach(async () => { await rm(root, { recursive: true, force: true }); });

  it.each([[141, true], [143, true], [142, false]] as const)('reads v%i (compressed %s) without changing the package', async (version, compressed) => {
    const path = join(root, 'Map_int.bsm');
    const entry = cat([bytes(2), wide('Find'), wide('')]);
    const file = pkg(version, compressed, 'Terminal', cat([field(2, wide('Hello')), field(3, entry, 0x59), field(6, wide('Never'))]));
    await writeFile(path, file);
    const result = await mapProperties(path, signal);
    expect(result).toEqual([
      { pkg: 'Map', object: 'Terminal', key: 'MessageText', value: 'Hello' },
      { pkg: 'Map', object: 'Terminal', key: 'Entry', value: '("Find","")', array: true },
    ]);
    expect(await mapProperties(path, signal)).toEqual(result);
    expect(await readFile(path)).toEqual(file);
  });

  it('keeps empty array slots and omits non-display data in script defaults', async () => {
    const path = join(root, 'Dialog.u');
    const none = Buffer.alloc(5);
    const data = cat([bytes(2), none, field(6, wide('Internal')), field(5, wide('Hi "Joe"')), none]);
    await writeFile(path, pkg(143, true, 'SubtitleManager', field(4, data, 0x59)));
    expect(await mapProperties(path, signal)).toEqual([
      { pkg: 'Dialog', object: 'SubtitleManager', key: 'Subtitles', value: '((),(Text="Hi \\"Joe\\""))', array: true },
    ]);
  });

  it('refuses invalid block lengths, truncated tables and cancellation', async () => {
    const path = join(root, 'Sample.bsm');
    const file = pkg(141, true, 'Demo', field(2, wide('Test')));
    await writeFile(path, file);
    await expect(mapProperties(path, AbortSignal.abort())).rejects.toThrow();
    file.writeUInt32LE(1, 72);
    await writeFile(path, file);
    await expect(mapProperties(path, signal)).rejects.toThrow('block size');
    await writeFile(path, file.subarray(0, 20));
    await expect(mapProperties(path, signal)).rejects.toThrow('Incomplete map');
  });
});

function tag(type: number, data: Buffer) {
  const prefix = Buffer.alloc(2);
  prefix.writeUInt16LE((type << 6) | Math.min(63, data.length));
  return cat([prefix, data.length < 63 ? bytes() : int(data.length), data]);
}
function movie(compressed: boolean, tags: Buffer) {
  const body = cat([Buffer.alloc(5), tags, bytes(0, 0)]);
  return cat([Buffer.from(compressed ? 'CWS' : 'FWS'), bytes(7), int(8 + body.length), compressed ? deflateSync(body) : body]);
}
const edit = (key: string, title: string) => tag(37, cat([bytes(1, 0, 0, 128, 0), Buffer.from(key + '\0' + title + '\0')]));

describe('legacy UI label discovery', () => {
  it.each([false, true])('reads only named display text in nested sprites (compressed %s)', compressed => {
    const tags = cat([tag(12, bytes(1)), edit('instance1', 'Discard'), edit('code', 'asset.sfx'),
      edit('MenuStart', ' Start '), edit('label', '123'), bytes(0, 0)]);
    const file = movie(compressed, tag(39, cat([int(1), tags])));
    expect(movieLabels('Menu', file)).toEqual([{ section: 'Menu', key: 'MenuStart', value: 'Start' }]);
  });
  it('rejects broken lengths and an unterminated edit field', () => {
    const file = movie(false, edit('A', 'Text'));
    expect(() => movieLabels('Menu', file.subarray(0, -1))).toThrow('length');
    expect(() => movieLabels('Menu', movie(false, bytes(62, 1)))).toThrow('Truncated');
    expect(() => movieLabels('Menu', movie(false, tag(37, bytes(1, 0, 0, 128, 0, 1))))).toThrow('terminator');
  });
});
