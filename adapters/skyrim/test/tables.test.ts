import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { runAdapterConformance } from '@babelforge/adapter-kit';
import adapter from '../src/index.js';
import { readBsaTables } from '../src/bsa.js';
import { parseTable, prepareTableTarget, writeTable } from '../src/strings.js';

it.each([false, true])('round trips Skyrim string tables with size prefixes %s', (prefixed) => {
  const text = new Map([[10, 'Água'], [20, '“Olá!”'], [30, '']]);
  const bytes = writeTable(text, prefixed);
  expect(parseTable(bytes, prefixed)).toEqual(text);
  expect(() => parseTable(bytes.subarray(0, -1), prefixed)).toThrow();
  expect(() => writeTable(new Map([[10, '🚀']]), prefixed)).toThrow(/unsupported.*U\+1F680/i);
});

it.each([false, true])('encodes compatible export targets with size prefixes %s', (prefixed) => {
  const target = prepareTableTarget('Ac\u0327a\u0303o, \uFEFFTomā!\r\n{player} paga 10€.');
  expect(target).toBe('Ação, Toma!\r\n{player} paga 10€.');
  expect(parseTable(writeTable(new Map([[1, target]]), prefixed), prefixed).get(1)).toBe(target);
  expect(() => writeTable(new Map([[1, prepareTableTarget('漢')]]), prefixed)).toThrow(/U\+6F22/);
});

it('reads a compressed Skyrim Classic localization entry without copying the archive', async () => {
  const table = writeTable(new Map([[1, 'Test']]), false);
  const dataSize = Buffer.alloc(4);
  dataSize.writeUInt32LE(table.length);
  const payload = Buffer.concat([dataSize, deflateSync(table)]);
  const dir = Buffer.from('strings\0');
  const name = Buffer.from('skyrim_english.strings\0');
  const header = Buffer.alloc(36);
  header.write('BSA\0');
  [104, 36, 7, 1, 1, dir.length, name.length].forEach((n, idx) => header.writeUInt32LE(n, 4 + idx * 4));
  const folder = Buffer.alloc(16);
  folder.writeUInt32LE(1, 8);
  folder.writeUInt32LE(36 + 16 + name.length, 12);
  const file = Buffer.alloc(16);
  file.writeUInt32LE(payload.length, 8);
  file.writeUInt32LE(36 + 16 + 1 + dir.length + 16 + name.length, 12);
  const bsa = Buffer.concat([header, folder, Buffer.from([dir.length]), dir, file, name, payload]);
  const root = await mkdtemp(join(tmpdir(), 'bf-skyrim-bsa-'));
  try {
    const path = join(root, 'fixture.bsa');
    await writeFile(path, bsa);
    expect(await readBsaTables(path, new Set(['strings/skyrim_english.strings']))).toEqual(
      new Map([['strings/skyrim_english.strings', table]]),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('round trips all three string table layouts and the UTF-16 menu', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bf-table-contract-'));
  try {
    const fixtureDir = join(root, 'fixture');
    const data = join(fixtureDir, 'Data');
    await mkdir(join(data, 'Strings'), { recursive: true });
    await mkdir(join(data, 'Interface'));
    await writeFile(join(fixtureDir, 'TESV.exe'), '');
    await writeFile(join(data, 'Skyrim.esm'), '');
    for (const ext of ['STRINGS', 'DLSTRINGS', 'ILSTRINGS']) {
      await writeFile(join(data, 'Strings', 'Skyrim_English.' + ext), writeTable(new Map([[1, 'Start']]), ext !== 'STRINGS'));
    }
    await writeFile(join(data, 'Interface/Translate_ENGLISH.txt'), '\uFEFF$PLAY\tPlay\r\n', 'utf16le');
    expect(await runAdapterConformance(adapter, { fixtureDir, workDir: join(root, 'work') }))
      .toEqual({ level: 'L2', failures: [] });
  } finally { await rm(root, { recursive: true, force: true }); }
});
