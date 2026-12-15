import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import type { RetroPlatform, RetroProfile, TranslationProvider } from '@babelforge/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inspectImage } from '../src/main/ipc/retro-media.js';
import { updateSector } from '../src/main/ipc/retro-cd.js';
import { emulatorArgs, RetroWorkspace, type RetroFileKind } from '../src/main/ipc/retro-workspace.js';

const roots: string[] = [];
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const TEXT = 'Start %s';
const TARGET = 'Jogar %s';
const DEFAULT_OFFSET = 1024;

afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

function cartridge(platform: RetroPlatform): Buffer {
  const size = platform === 'n64' ? 0x102000 : 32784;
  const data = Buffer.alloc(size);
  if (platform === 'nes') {
    data.write('NES\x1a', 0, 'latin1');
    data[4] = 2;
  } else if (platform === 'snes') {
    const header = 0x7fc0;
    data[header + 21] = 0x20;
    data.writeUInt16LE(0xffff, header + 28);
    data.writeUInt16LE(0x8000, header + 60);
    return data.subarray(0, 32768);
  } else if (platform === 'megadrive') {
    data.write('SEGA', 0x100);
  } else if (platform === 'n64') {
    data.writeUInt32BE(0x80371240);
  } else if (platform === 'gba') {
    data[0xb2] = 0x96;
    data[0xbd] = 0x51;
  } else if (platform === 'gb') {
    Buffer.from('ceed6666cc0d', 'hex').copy(data, 0x104);
    data[0x14d] = 231;
    return data.subarray(0, 32768);
  }
  return data;
}

const SECTOR = 2048;
function both16(data: Buffer, offset: number, n: number) {
  data.writeUInt16LE(n, offset);
  data.writeUInt16BE(n, offset + 2);
}
function both32(data: Buffer, offset: number, n: number) {
  data.writeUInt32LE(n, offset);
  data.writeUInt32BE(n, offset + 4);
}
function record(name: string, sector: number, size: number, directory = false) {
  const length = 33 + name.length + Number(name.length % 2 === 0);
  const bytes = Buffer.alloc(length);
  bytes[0] = length;
  both32(bytes, 2, sector);
  both32(bytes, 10, size);
  bytes[25] = directory ? 2 : 0;
  both16(bytes, 28, 1);
  bytes[32] = name.length;
  bytes.write(name, 33, 'ascii');
  return bytes;
}

function disc(platform: 'ps1' | 'ps2' | 'ps3', size = 33 * SECTOR): Buffer {
  const data = Buffer.alloc(size);
  const pvd = 16 * SECTOR;
  Buffer.from([1, 67, 68, 48, 48, 49, 1]).copy(data, pvd);
  both16(data, pvd + 128, SECTOR);
  record('\0', 18, SECTOR, true).copy(data, pvd + 156);
  if (platform === 'ps3') {
    Buffer.concat([record('PS3_DISC.SFB;1', 29, 16), record('PS3_GAME', 20, SECTOR, true)]).copy(data, 18 * SECTOR);
    record('USRDIR', 21, SECTOR, true).copy(data, 20 * SECTOR);
    record('DIALOG.TXT;1', 30, size - 30 * SECTOR).copy(data, 21 * SECTOR);
  } else {
    const config = platform === 'ps2' ? 'BOOT2 = cdrom0:\\DEMO.ELF;1\r\n' : 'BOOT = cdrom:\\DEMO.EXE;1\r\n';
    Buffer.concat([record('SYSTEM.CNF;1', 20, config.length), record('DIALOG.TXT;1', 30, size - 30 * SECTOR)]).copy(data, 18 * SECTOR);
    data.write(config, 20 * SECTOR);
  }
  return data;
}

function rawDisc(iso: Buffer, mode: 1 | 2) {
  const raw = Buffer.alloc(iso.length / SECTOR * 2352);
  for (let pos = 0; pos < raw.length; pos += 2352) {
    const sector = raw.subarray(pos, pos + 2352);
    sector.fill(255, 1, 11);
    sector[15] = mode;
    const logical = pos / 2352 * SECTOR;
    iso.copy(sector, mode === 1 ? 16 : 24, logical, logical + SECTOR);
    updateSector(sector, mode);
  }
  return raw;
}

function applyBps(source: Buffer, patch: Buffer): Buffer {
  expect(patch.subarray(0, 4).toString()).toBe('BPS1');
  let pos = 4;
  const number = () => {
    let shift = 1;
    let result = 0;
    while (true) {
      const byte = patch[pos++]!;
      result += (byte & 127) * shift;
      if (byte & 128) return result;
      shift *= 128;
      result += shift;
    }
  };
  expect(number()).toBe(source.length);
  const out = Buffer.alloc(number());
  const metadata = number();
  pos += metadata;
  let j = 0;
  while (pos < patch.length - 12) {
    const action = number();
    const size = (action >>> 2) + 1;
    if (action % 4 === 0) source.copy(out, j, j, j + size);
    else {
      expect(action % 4).toBe(1);
      patch.copy(out, j, pos, pos + size);
      pos += size;
    }
    j += size;
  }
  expect(j).toBe(out.length);
  expect(patch.readUInt32LE(pos)).toBe(crc32(source));
  expect(patch.readUInt32LE(pos + 4)).toBe(crc32(out));
  expect(patch.readUInt32LE(pos + 8)).toBe(crc32(patch.subarray(0, -4)));
  return out;
}

function applyVcd(source: Buffer, patch: Buffer): Buffer {
  expect(patch.subarray(0, 5).toString('hex')).toBe('d6c3c40000');
  let pos = 5;
  const number = (cursor: { at: number }) => {
    let value = 0;
    let byte: number;
    do {
      byte = patch[cursor.at++]!;
      value = value * 128 + (byte & 127);
    } while (byte & 128);
    return value;
  };
  const windows: Buffer[] = [];
  while (pos < patch.length) {
    expect(patch[pos++]).toBe(1);
    const header = { at: pos };
    const baseLen = number(header);
    const base = number(header);
    const length = number(header);
    const end = header.at + length;
    const target = Buffer.alloc(number(header));
    expect(patch[header.at++]).toBe(0);
    const dataLen = number(header);
    const instructionLen = number(header);
    const addressLen = number(header);
    let data = header.at;
    const command = { at: data + dataLen };
    const address = { at: command.at + instructionLen };
    const instructionsEnd = address.at;
    expect(instructionsEnd + addressLen).toBe(end);
    let out = 0;
    while (command.at < instructionsEnd) {
      const op = patch[command.at++];
      const len = number(command);
      if (op === 1) {
        patch.copy(target, out, data, data + len);
        data += len;
      } else {
        expect(op).toBe(19);
        const offset = number(address);
        expect(offset + len).toBeLessThanOrEqual(baseLen);
        source.copy(target, out, base + offset, base + offset + len);
      }
      out += len;
    }
    expect(out).toBe(target.length);
    expect(address.at).toBe(end);
    windows.push(target);
    pos = end;
  }
  return Buffer.concat(windows);
}

async function setup(bytes: Buffer, platform: RetroPlatform, slots: RetroProfile['slots'], ext: string = platform) {
  const root = await mkdtemp(join(tmpdir(), 'bf-retro-test-'));
  roots.push(root);
  const path = join(root, `test.${ext}`);
  const profilePath = join(root, 'test.bfretro.json');
  const profile: RetroProfile = { version: 1, title: 'Demo', platform, sha256: sha(bytes), sourceLanguage: 'en',
    encoding: 'latin1', slots };
  await writeFile(path, bytes);
  await writeFile(profilePath, JSON.stringify(profile));
  const launch = vi.fn(async () => undefined);
  const translate = vi.fn<TranslationProvider['translate']>(async (request) => ({
    ok: true, value: { batchId: request.batchId, model: 'fixture', usage: { inputTokens: 123, outputTokens: 35 },
      items: request.segments.map(({ id }) => ({ id, target: TARGET })),
    },
  }));
  const provider: TranslationProvider = {
    info: { id: 'fixture', kind: 'mock', displayName: 'Fixture', local: true }, estimateTokens: () => 100,
    healthCheck: async () => ({ ok: true, value: { model: 'fixture', latencyMs: 1 } }), translate,
  };
  const paths: Record<RetroFileKind, string> = { image: path, profile: profilePath, emulator: join(root, 'emulator.exe') };
  await writeFile(paths.emulator, '');
  const options = { dataDir: root, pickFile: async (kind: RetroFileKind) => paths[kind],
    pickFolder: async () => root, providers: () => provider, launch };
  const workspace = new RetroWorkspace(options);
  return { workspace, options, path, profilePath, profile, paths, launch, translate };
}

describe('console translation workspace', () => {
  it('opens PlayStation disc images with the emulator-specific launch flags', () => {
    const disc = '/test output/translated.iso';
    expect(emulatorArgs('/emulators/pcsx-redux.exe', 'ps1', disc)).toEqual(['-run', '-iso', disc]);
    expect(emulatorArgs('/emulators/Play!.exe', 'ps2', disc)).toEqual(['--disc', disc]);
    expect(emulatorArgs('/emulators/other.exe', 'ps2', disc)).toEqual([disc]);
  });

  it.each(['nes', 'snes', 'megadrive', 'n64', 'gb', 'gba'] as const)(
    'preserves the original and exports a round-trippable BPS for %s', async (platform) => {
      const offset = platform === 'n64' ? 0x101013 : DEFAULT_OFFSET;
      const bytes = cartridge(platform);
      bytes.write(TEXT, offset);
      const { workspace, path } = await setup(bytes, platform, [{ id: 'start', offset, capacity: 16, terminated: true }]);
      const selected = (await workspace.pickImage())!;
      expect(selected.image.platform).toBe(platform);
      const project = (await workspace.importProfile(selected.selection, 'pt-BR'))!;
      await workspace.edit(project.id, 'start', TARGET);
      const artifact = (await workspace.export(project.id))!.artifact!;
      const output = await readFile(artifact.image);
      expect(output.toString('latin1', offset, offset + TARGET.length)).toBe(TARGET);
      expect(artifact.sha256).toBe(sha(output));
      expect(applyBps(bytes, await readFile(artifact.patch)).equals(output)).toBe(true);
      expect((await readFile(path)).equals(bytes)).toBe(true);
      if (platform === 'megadrive') {
        let sum = 0;
        for (let i = 0x200; i < output.length; i += 2) sum += output.readUInt16BE(i);
        expect(output.readUInt16BE(0x18e)).toBe(sum & 0xffff);
      }
      if (platform === 'snes') expect(output.reduce((s, byte) => s + byte, 0) & 0xffff).toBe(output.readUInt16LE(0x7fde));
    },
  );

  it.each([2, 4] as const)('translates unaligned N64 slots in %i-byte swapped order', async (width) => {
    const offset = 0x101013;
    const native = cartridge('n64');
    native.write(TEXT, offset);
    const bytes = width === 2 ? native.swap16() : native.swap32();
    const { workspace } = await setup(bytes, 'n64', [{ id: 'start', offset, capacity: 16, terminated: true }], width === 2 ? 'v64' : 'n64');
    const image = (await workspace.pickImage())!;
    expect(image.image.format).toBe(width === 2 ? 'n64-v64' : 'n64-n64');
    const project = (await workspace.importProfile(image.selection, 'es'))!;
    expect(project.segments[0]?.source).toBe(TEXT);
    await workspace.edit(project.id, 'start', TARGET);
    const artifact = (await workspace.export(project.id))!.artifact!;
    const output = applyBps(bytes, await readFile(artifact.patch));
    if (width === 2) output.swap16();
    else output.swap32();
    expect(output.toString('ascii', offset, offset + TARGET.length)).toBe(TARGET);
  });

  // CRC markers were generated in an otherwise zero-filled test bootstrap.
  it.each([
    ['892679fb', 'c71530a120b9bf92'],
    ['875e923f', '7d67d0b0cc77aa55'],
    ['8fe65e21', '21f1dacb916f968a'],
    ['ed93dcb9', '325ebefe037b2092'],
  ])('recomputes the N64 boot-region checksum for marker %s', async (marker, checksum) => {
    const offset = 0x1057;
    const original = cartridge('n64');
    original.write(marker, 0xffc, 'hex');
    original.write(TEXT, offset);
    const { workspace } = await setup(original, 'n64', [{ id: 'start', offset, capacity: 16, terminated: true }], 'z64');
    const { selection } = (await workspace.pickImage())!;
    const project = (await workspace.importProfile(selection, 'pt-BR'))!;
    await workspace.edit(project.id, 'start', TARGET);
    const artifact = (await workspace.export(project.id))!.artifact!;
    const output = applyBps(original, await readFile(artifact.patch));
    expect(output.subarray(0x10, 0x18).toString('hex')).toBe(checksum);
  });

  it.each(['ps1', 'ps2', 'ps3'] as const)('uses only the named readable asset and produces VCDIFF for %s', async (platform) => {
    const limit = 4 * 1024 * 1024;
    const original = disc(platform, limit + 2 * SECTOR);
    const offset = limit - 3;
    original.write(TEXT, offset);
    const file = platform === 'ps3' ? 'PS3_GAME/USRDIR/DIALOG.TXT' : 'DIALOG.TXT';
    const { workspace, profile, profilePath } = await setup(original, platform, [{ id: 'start', offset, file, capacity: 16, terminated: true }], 'iso');
    const { selection, image } = (await workspace.pickImage())!;
    expect(image.platform).toBe(platform);
    await writeFile(profilePath, JSON.stringify({ ...profile, slots: [{ ...profile.slots[0], file: 'UNKNOWN.TXT' }] }));
    await expect(workspace.importProfile(selection, 'pt-BR')).rejects.toMatchObject({ code: 'VALIDATION_FAILED', hint: 'start' });
    await writeFile(profilePath, JSON.stringify(profile));
    const project = (await workspace.importProfile(selection, 'pt-BR'))!;
    await workspace.edit(project.id, 'start', TARGET);
    const artifact = (await workspace.export(project.id))!.artifact!;
    const output = await readFile(artifact.image);
    const expected = Buffer.from(original);
    expected.write(TARGET, offset);
    expect(output.equals(expected)).toBe(true);
    expect(applyVcd(original, await readFile(artifact.patch)).equals(expected)).toBe(true);
    expect(JSON.parse(await readFile(artifact.manifest, 'utf8'))).toMatchObject({ sourceSha256: sha(original), targetSha256: sha(output) });
  });

  it.each([1, 2] as const)('translates Mode %i BIN/CUE, repairs modified sectors and opens the exported CUE', async (mode) => {
    const original = disc('ps1');
    const offset = 31 * SECTOR - 2;
    original.write(TEXT, offset);
    const raw = rawDisc(original, mode);
    const { workspace, options, paths, path, launch } = await setup(raw, 'ps1', [
      { id: 'start', offset, file: 'DIALOG.TXT', capacity: 16, terminated: true },
    ], 'bin');
    expect(await inspectImage(path)).toMatchObject({ platform: 'ps1', format: 'raw-cd', patch: null });
    paths.image = join(options.dataDir, 'test.cue');
    await writeFile(paths.image, `FILE "test.bin" BINARY\nTRACK 01 MODE${mode}/2352\nINDEX 01 00:00:00\n`);
    const image = (await workspace.pickImage())!;
    const project = (await workspace.importProfile(image.selection, 'pt-BR'))!;
    await workspace.edit(project.id, 'start', TARGET);
    const artifact = (await workspace.export(project.id))!.artifact!;
    expect(await readFile(artifact.cue!, 'utf8')).toContain(`TRACK 01 MODE${mode}/2352`);
    const output = await readFile(artifact.image);
    const expected = Buffer.from(original);
    expected.write(TARGET, offset);
    expect(output.equals(rawDisc(expected, mode))).toBe(true);
    expect(applyVcd(raw, await readFile(artifact.patch)).equals(output)).toBe(true);
    expect((await readFile(path)).equals(raw)).toBe(true);
    expect(await workspace.launch(project.id)).toBe(true);
    // The picker resolves the selected executable, including Windows 8.3 temp paths.
    expect(launch).toHaveBeenCalledWith(await realpath(paths.emulator), artifact.cue);
  });

  it('copies a readable PS3 folder, exports only per-asset patches, and launches its copied boot file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bf-ps3-'));
    roots.push(root);
    const game = join(root, 'Game');
    const asset = 'PS3_GAME/USRDIR/SCENES.TXT';
    const boot = 'PS3_GAME/USRDIR/EBOOT.BIN';
    const original = Buffer.alloc(24);
    original.write(TEXT);
    await mkdir(join(game, 'PS3_GAME/USRDIR'), { recursive: true });
    await writeFile(join(game, 'PS3_DISC.SFB'), '.SFB');
    await writeFile(join(game, 'PS3_GAME/PARAM.SFO'), '\0PSF');
    await writeFile(join(game, boot), 'synthetic executable');
    await writeFile(join(game, asset), original);
    const profilePath = join(root, 'profile.json');
    const exe = join(root, 'emulator.exe');
    await writeFile(exe, '');
    const launch = vi.fn(async () => undefined);
    let folder = game;
    const workspace = new RetroWorkspace({
      dataDir: root, pickFile: async (kind) => kind === 'profile' ? profilePath : exe, pickFolder: async () => folder,
      providers: () => undefined, launch,
    });
    const { selection, image } = (await workspace.pickPs3())!;
    expect(image).toMatchObject({ platform: 'ps3', format: 'ps3-folder', patch: 'xdelta' });
    const profile: RetroProfile = {
      version: 1, title: 'Demo', platform: 'ps3', sourceLanguage: 'en', sha256: image.sha256, encoding: 'ascii',
      slots: [{ id: 'begin', offset: 0, capacity: 24, terminated: true, file: boot }],
    };
    await writeFile(profilePath, JSON.stringify(profile));
    await expect(workspace.importProfile(selection, 'pt-BR')).rejects.toMatchObject({ code: 'VALIDATION_FAILED', hint: 'begin' });
    profile.slots[0]!.file = asset;
    await writeFile(profilePath, JSON.stringify(profile));
    const project = (await workspace.importProfile(selection, 'pt-BR'))!;
    await workspace.edit(project.id, 'begin', TARGET);
    await expect(workspace.export(project.id)).rejects.toMatchObject({ code: 'PATH_NOT_APPROVED' });
    folder = root;
    const artifact = (await workspace.export(project.id))!.artifact!;
    const manifest = JSON.parse(await readFile(artifact.manifest, 'utf8'));
    expect(manifest.assets).toEqual([{ file: asset, patch: 'asset-1.xdelta', sourceSha256: sha(original), targetSha256: expect.any(String) }]);
    const output = await readFile(join(artifact.image, asset));
    expect(output.toString('ascii', 0, TARGET.length)).toBe(TARGET);
    expect(applyVcd(original, await readFile(join(artifact.patch, 'asset-1.xdelta'))).equals(output)).toBe(true);
    expect((await readFile(join(game, asset))).equals(original)).toBe(true);
    expect(await workspace.launch(project.id)).toBe(true);
    expect(launch).toHaveBeenCalledWith(await realpath(exe), join(artifact.image, boot));
  });

  it('shares one Codex response only across identical pending menu fields and preserves manual edits', async () => {
    const bytes = cartridge('megadrive');
    const slots: RetroProfile['slots'] = Array.from({ length: 52 }, (_, i) => ({
      id: `item-${i}`, offset: DEFAULT_OFFSET + i * 24, capacity: i === 48 ? 18 : 16, terminated: true,
      category: i >= 50 ? 'dialogue' : 'menu',
    }));
    for (const [i, slot] of slots.entries()) bytes.write(i === 49 ? 'Play %s' : TEXT, slot.offset);
    const { workspace, translate } = await setup(bytes, 'megadrive', slots);
    const { selection } = (await workspace.pickImage())!;
    const { id } = (await workspace.importProfile(selection, 'pt-BR'))!;
    await workspace.edit(id, 'item-0', 'Iniciar %s');
    const result = await workspace.translateBatch(id, 'codex', 0);
    expect(translate.mock.calls[0]![0].segments.map((s) => s.id)).toEqual([
      'item-1', 'item-48', 'item-49', 'item-50', 'item-51',
    ]);
    expect(result.next).toBeNull();
    expect(result.project.translated).toBe(52);
    expect(result.project.segments[0]?.target).toBe('Iniciar %s');
    expect(result.project.segments.slice(1).every((s) => s.target === TARGET)).toBe(true);
    expect(result.project.usage).toEqual({ inputTokens: 123, outputTokens: 35 });
    await workspace.translateBatch(id, 'codex', 0);
    expect(translate).toHaveBeenCalledTimes(1);
  });

  it('validates shared labels at every position, then retries only the blocked group', async () => {
    const bytes = cartridge('megadrive');
    const slots: RetroProfile['slots'] = [0, 1, 2].map((i) => ({
      id: `item-${i}`, offset: DEFAULT_OFFSET + i * 24, capacity: 16, category: 'menu', terminated: true,
    }));
    for (const [i, slot] of slots.entries()) bytes.write(i === 1 ? 'Play %s' : TEXT, slot.offset);
    const { workspace, translate } = await setup(bytes, 'megadrive', slots);
    const { selection } = (await workspace.pickImage())!;
    const { id } = (await workspace.importProfile(selection, 'pt-BR'))!;
    translate.mockImplementationOnce(async ({ batchId }) => ({
      ok: true, value: { batchId, model: 'fixture', items: [
        { id: 'item-1', target: 'Iniciar %s' }, { id: 'item-0', target: 'Jogar' },
      ] },
    }));
    const initial = await workspace.translateBatch(id, 'codex', 0);
    expect(initial.project.segments.map((s) => s.issue)).toEqual(['tokens', undefined, 'tokens']);
    await expect(workspace.export(id)).rejects.toMatchObject({ code: 'TRANSLATION_INCOMPLETE' });
    const retried = await workspace.translateBatch(id, 'codex', 0);
    expect(translate.mock.calls[1]![0].segments.map((s) => s.id)).toEqual(['item-0']);
    expect(retried.project.segments.map((s) => s.target)).toEqual([TARGET, 'Iniciar %s', TARGET]);
  });

  it('keeps other providers on their original batch size', async () => {
    const bytes = cartridge('megadrive');
    const slots: RetroProfile['slots'] = Array.from({ length: 17 }, (_, i) => ({
      id: `item-${i}`, offset: DEFAULT_OFFSET + i * 24, capacity: 16, category: 'menu', terminated: true,
    }));
    for (const slot of slots) bytes.write(TEXT, slot.offset);
    const { workspace, translate } = await setup(bytes, 'megadrive', slots);
    const { selection } = (await workspace.pickImage())!;
    const { id } = (await workspace.importProfile(selection, 'pt-BR'))!;
    const batch = await workspace.translateBatch(id, 'claude-code', 0);
    expect(batch.next).toBe(16);
    expect(translate.mock.calls[0]![0].segments).toHaveLength(16);
  });

  it('keeps the first long field for the next Codex call without skipping or resending items', async () => {
    const bytes = cartridge('megadrive');
    const slots = [0, 1, 2].map((i) => ({
      id: `item-${i}`, offset: DEFAULT_OFFSET + i * 4096, capacity: 4096, terminated: true,
    }));
    for (const [i, slot] of slots.entries()) bytes.write('a'.repeat(i === 2 ? 10 : 3000) + ' %s', slot.offset);
    const { workspace, translate } = await setup(bytes, 'megadrive', slots);
    const { selection } = (await workspace.pickImage())!;
    const { id } = (await workspace.importProfile(selection, 'pt-BR'))!;
    const first = await workspace.translateBatch(id, 'codex', 0);
    expect(first.next).toBe(1);
    const last = await workspace.translateBatch(id, 'codex', first.next!);
    expect(last.next).toBeNull();
    expect(last.project.translated).toBe(3);
    expect(translate.mock.calls.map(([req]) => req.segments.map((s) => s.id))).toEqual([['item-0'], ['item-1', 'item-2']]);
  });

  it('resumes only pending entries after restart, rejects bad responses and records token usage', async () => {
    const bytes = cartridge('megadrive');
    const slots = Array.from({ length: 42 }, (_, i) => ({ id: `line-${i}`, offset: DEFAULT_OFFSET + i * 20, capacity: 16, terminated: true }));
    for (const slot of slots) bytes.write(TEXT, slot.offset);
    const { workspace, options, translate, path, paths, launch } = await setup(bytes, 'megadrive', slots);
    const chosen = (await workspace.pickImage())!;
    const project = (await workspace.importProfile(chosen.selection, 'pt-BR'))!;
    expect((await workspace.edit(project.id, 'line-0', 'Café com leite %s')).segments[0]?.issue).toBe('capacity');
    expect((await workspace.edit(project.id, 'line-0', 'Jogar')).segments[0]?.issue).toBe('tokens');
    await workspace.edit(project.id, 'line-0', TARGET);
    const batch = await workspace.translateBatch(project.id, 'codex', 0);
    expect(batch.project.translated).toBe(41);
    expect(batch.next).toBe(41);
    expect(translate.mock.calls[0]?.[0].segments.map((s) => s.id)).not.toContain('line-0');
    await workspace.dispose();
    const resumed = new RetroWorkspace(options);
    expect((await resumed.list())[0]?.translated).toBe(41);
    translate.mockResolvedValueOnce({ ok: true, value: { batchId: 'invalid', items: [], model: 'fixture' } });
    await expect(resumed.translateBatch(project.id, 'codex', 0)).rejects.toMatchObject({ code: 'PROVIDER_BAD_RESPONSE' });
    const result = await resumed.translateBatch(project.id, 'codex', 0);
    expect(translate.mock.calls.at(-1)?.[0].segments.map((s) => s.id)).toEqual(['line-41']);
    expect(result.project.translated).toBe(slots.length);
    expect(result.project.usage).toEqual({ inputTokens: 246, outputTokens: 70 });
    const artifact = (await resumed.export(project.id))!.artifact!;
    expect(await resumed.launch(project.id)).toBe(true);
    expect(launch).toHaveBeenCalledWith(await realpath(paths.emulator), artifact.image);
    const mutated = Buffer.from(bytes);
    mutated[1550] = 42;
    await writeFile(path, mutated);
    await expect(resumed.export(project.id)).rejects.toMatchObject({ code: 'SOURCE_HASH_MISMATCH' });
    await writeFile(artifact.image, mutated);
    await expect(resumed.launch(project.id)).rejects.toMatchObject({ code: 'SOURCE_HASH_MISMATCH' });
  });

  it.runIf(Boolean(process.env['BF_VERIFY_XDELTA']))('round-trips a multi-window patch with xdelta3', async () => {
    const original = disc('ps2', 5 * 1024 * 1024);
    const offset = 4 * 1024 * 1024 - 1;
    original.write(TEXT, offset);
    const { workspace, path, options } = await setup(original, 'ps2', [
      { id: 'start', offset, file: 'DIALOG.TXT', capacity: 24, terminated: true },
    ], 'iso');
    const { selection } = (await workspace.pickImage())!;
    const project = (await workspace.importProfile(selection, 'pt-BR'))!;
    await workspace.edit(project.id, 'start', TARGET);
    const artifact = (await workspace.export(project.id))!.artifact!;
    const decoded = join(options.dataDir, 'decoded.iso');
    execFileSync(process.env['BF_VERIFY_XDELTA']!, ['-d', '-s', path, artifact.patch, decoded]);
    expect((await readFile(decoded)).equals(await readFile(artifact.image))).toBe(true);
  });

  it('rejects duplicate or overlapping slots and stale profiles before translation', async () => {
    const bytes = cartridge('megadrive');
    bytes.write(TEXT, DEFAULT_OFFSET);
    const slot = { id: 'start', offset: DEFAULT_OFFSET, capacity: 16, terminated: true };
    const { workspace, profile, profilePath, translate } = await setup(bytes, 'megadrive', [slot, { ...slot, id: 'overlap' }]);
    const { selection } = (await workspace.pickImage())!;
    await expect(workspace.importProfile(selection, 'fr')).rejects.toMatchObject({ code: 'VALIDATION_FAILED', hint: 'overlap' });
    await writeFile(profilePath, JSON.stringify({ ...profile, sha256: 'a'.repeat(64), slots: [slot] }));
    await expect(workspace.importProfile(selection, 'fr')).rejects.toMatchObject({ code: 'SOURCE_HASH_MISMATCH' });
    expect(translate).not.toHaveBeenCalled();
  });
});
