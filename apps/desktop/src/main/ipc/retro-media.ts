import { DATA_SECTOR, RAW_SECTOR, isForm1, payloadStart, type CdMode } from './retro-cd.js';
import { createHash } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import { basename } from 'node:path';
import type { BfErrorCode, RetroImage, RetroProfile } from '@babelforge/contracts';

const SECTOR = DATA_SECTOR;

export class RetroError extends Error {
  constructor(readonly code: BfErrorCode, message: string, readonly hint?: string) {
    super(message);
  }
}

export async function readBytes(file: FileHandle, offset: number, size: number): Promise<Buffer> {
  const bytes = Buffer.alloc(size);
  let read = 0;
  while (read < size) {
    const result = await file.read(bytes, read, size - read, offset + read);
    if (result.bytesRead === 0) break;
    read += result.bytesRead;
  }
  return bytes.subarray(0, read);
}

export async function hashMedia(file: FileHandle): Promise<string> {
  const hash = createHash('sha256');
  for await (const bytes of file.createReadStream({ start: 0, autoClose: false })) hash.update(bytes);
  return hash.digest('hex');
}

type ImageKind = Pick<RetroImage, 'platform' | 'format' | 'patch'>;
type Extent = { lba: number; length: number; directory: boolean };
type Iso = { root: Extent; stride: number; payload: number; bytes: number };
type Media = ImageKind & { iso?: Iso; rawMode?: CdMode; snesHeader?: number; protectedHeader?: number; prgEnd?: number };

function extent(record: Buffer): Extent {
  const lba = record.readUInt32LE(2);
  const length = record.readUInt32LE(10);
  if (lba !== record.readUInt32BE(6) || length !== record.readUInt32BE(14) || record[1] !== 0
      || record[26] !== 0 || record[27] !== 0 || ((record[25] ?? 0) & 0x80)) {
    throw new RetroError('VALIDATION_FAILED', 'Unsupported ISO file extent');
  }
  return { lba, length, directory: !!((record[25] ?? 0) & 2) };
}

async function isoBytes(file: FileHandle, iso: Iso, item: Extent, max: number): Promise<Buffer> {
  if (item.length > max || (item.lba + Math.ceil(item.length / SECTOR)) * iso.stride > iso.bytes) {
    throw new RetroError('VALIDATION_FAILED', 'ISO extent outside supported bounds');
  }
  if (iso.stride === SECTOR) return readBytes(file, item.lba * SECTOR, item.length);
  const parts: Buffer[] = [];
  for (let pos = 0; pos < item.length; pos += SECTOR) {
    const block = await readDataSector(file, item.lba + pos / SECTOR, iso.payload === 16 ? 1 : 2);
    parts.push(block.subarray(iso.payload, iso.payload + Math.min(SECTOR, item.length - pos)));
  }
  return Buffer.concat(parts);
}

async function directory(file: FileHandle, iso: Iso, item: Extent): Promise<Map<string, Extent>> {
  const bytes = await isoBytes(file, iso, item, 4 * 1024 * 1024);
  const entries = new Map<string, Extent>();
  for (let offset = 0; offset < bytes.length;) {
    const size = bytes[offset] ?? 0;
    if (!size) {
      offset += SECTOR - offset % SECTOR;
      continue;
    }
    const record = bytes.subarray(offset, offset + size);
    offset += size;
    if (record.length !== size || size < 34 || size < 33 + (record[32] ?? 0)) {
      throw new RetroError('VALIDATION_FAILED', 'Invalid ISO directory');
    }
    const name = record.subarray(33, 33 + (record[32] ?? 0)).toString('ascii').replace(/;1$/, '').toUpperCase();
    if (name !== '\0' && name !== '\x01' && !name.includes(';')) {
      if (entries.has(name)) throw new RetroError('VALIDATION_FAILED', 'Ambiguous ISO directory entry');
      entries.set(name, extent(record));
    }
  }
  return entries;
}

async function detectDisc(file: FileHandle, bytes: number): Promise<Media | undefined> {
  for (const [stride, payload] of [[SECTOR, 0], [2352, 16], [2352, 24]] as const) {
    if (bytes < 17 * stride || bytes % stride) continue;
    const mode: CdMode | undefined = stride === SECTOR ? undefined : payload === 16 ? 1 : 2;
    const raw = mode ? await readBytes(file, 16 * stride, stride) : undefined;
    if (raw && !isForm1(raw, mode!)) continue;
    const pvd = raw ? raw.subarray(payload, payload + SECTOR) : await readBytes(file, 16 * stride, SECTOR);
    if (!pvd.subarray(0, 7).equals(Buffer.from([1, 67, 68, 48, 48, 49, 1]))
        || pvd.readUInt16LE(128) !== SECTOR || pvd.readUInt16BE(130) !== SECTOR || (pvd[156] ?? 0) < 34) continue;
    const iso = { root: extent(pvd.subarray(156, 190)), stride, payload, bytes };
    const entries = await directory(file, iso, iso.root);
    if (stride === SECTOR && entries.get('PS3_GAME')?.directory && entries.has('PS3_DISC.SFB')) {
      return { platform: 'ps3', format: 'iso', patch: 'xdelta', iso };
    }
    const configuration = entries.get('SYSTEM.CNF');
    if (!configuration || configuration.directory || configuration.length > 64 * 1024) continue;
    const config = (await isoBytes(file, iso, configuration, 64 * 1024)).toString('ascii');
    const platform = /^\s*BOOT2\s*=\s*cdrom0:/im.test(config) ? 'ps2'
      : /^\s*BOOT\s*=\s*cdrom:/im.test(config) ? 'ps1' : undefined;
    if (platform) return { platform, format: stride === SECTOR ? 'iso' : 'raw-cd', patch: stride === SECTOR ? 'xdelta' : null, iso, ...(mode ? { rawMode: mode } : {}) };
  }
  return undefined;
}

function snes(bytes: Buffer, size: number): Media | undefined {
  for (const [header, modes] of [
    [0x7fc0, [0x20, 0x22, 0x30, 0x32]], [0xffc0, [0x21, 0x31]], [0x40ffc0, [0x25, 0x35]],
  ] as const) {
    const prefix = size % 1024 === 512 ? 512 : 0;
    const offset = header + prefix;
    if (size % 1024 !== prefix || bytes.length < offset + 64
        || !modes.some((mode) => mode === bytes[offset + 21])) continue;
    const sum = bytes.readUInt16LE(offset + 30);
    if ((sum ^ bytes.readUInt16LE(offset + 28)) !== 0xffff || bytes.readUInt16LE(offset + 60) < 0x8000) continue;
    return { platform: 'snes', format: 'snes-rom', patch: 'bps', snesHeader: offset, protectedHeader: prefix };
  }
  return undefined;
}

function handheld(head: Buffer, size: number): Media | undefined {
  if (size >= 0xc0 && head[0xb2] === 0x96
      && head.subarray(0xa0, 0xac).every((byte) => byte === 0 || byte >= 32 && byte <= 126)
      && head[0xbd] === ((-0x19 - head.subarray(0xa0, 0xbd).reduce((sum, byte) => sum + byte, 0)) & 255)) {
    return { platform: 'gba', format: 'gba-rom', patch: 'bps', protectedHeader: 0xc0 };
  }
  if (size >= 32768 && size % 16384 === 0 && head.subarray(0x104, 0x10a).equals(Buffer.from('ceed6666cc0d', 'hex'))
      && head[0x14d] === ((-25 - head.subarray(0x134, 0x14d).reduce((sum, byte) => sum + byte, 0)) & 255)) {
    return { platform: 'gb', format: 'gb-rom', patch: 'bps', protectedHeader: 0x150 };
  }
  return undefined;
}

export async function detectMedia(file: FileHandle, size: number): Promise<Media> {
  const head = await readBytes(file, 0, 0x220);
  const magic = head.subarray(0, 4).toString('hex');
  if (magic === '4e45531a' && size >= 16) {
    const start = (head[6]! & 4) ? 528 : 16;
    const nes2 = (head[7]! & 12) === 8;
    const high = head[9]! & 15;
    const code = head[4]!;
    const prg = nes2 && high === 15 ? 2 ** (code >>> 2) * ((code & 3) * 2 + 1)
      : (code + (nes2 ? high * 256 : 0)) * 16384;
    if (prg > 0 && start + prg <= size) return { platform: 'nes', format: 'ines', patch: 'bps', protectedHeader: start, prgEnd: start + prg };
  }
  if (size >= 0x200 && size % 2 === 0 && head.toString('ascii', 0x100, 0x104) === 'SEGA') {
    return { platform: 'megadrive', format: 'genesis-bin', patch: 'bps', protectedHeader: 0x200 };
  }
  if (size >= 0x1000 && size % 4 === 0) {
    if (magic === '80371240') return { platform: 'n64', format: 'n64-z64', patch: 'bps', protectedHeader: 0x1000 };
    if (magic === '37804012') return { platform: 'n64', format: 'n64-v64', patch: 'bps', protectedHeader: 0x1000 };
    if (magic === '40123780') return { platform: 'n64', format: 'n64-n64', patch: 'bps', protectedHeader: 0x1000 };
  }
  const detected = handheld(head, size)
    ?? await detectDisc(file, size)
    ?? (size >= 0x8000 ? snes(await readBytes(file, 0, Math.min(size, 0x410200)), size) : undefined);
  if (!detected) throw new RetroError('ENGINE_UNKNOWN', 'Console image not recognized');
  return detected;
}

export async function inspectImage(path: string, cueMode?: CdMode): Promise<RetroImage> {
  const file = await open(path, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new RetroError('GAME_NOT_FOUND', 'Select a regular console image');
    const { platform, format, patch, rawMode } = await detectMedia(file, stat.size);
    if (cueMode && cueMode !== rawMode) throw new RetroError('VALIDATION_FAILED', 'CUE mode does not match the disc');
    return { name: basename(path), bytes: stat.size, platform, format, patch: cueMode ? 'xdelta' : patch, sha256: await hashMedia(file) };
  } finally {
    await file.close();
  }
}

export function wordSize(media: ImageKind): number {
  return media.format === 'n64-v64' ? 2 : media.format === 'n64-n64' ? 4 : 1;
}

export function swapWords(bytes: Buffer, width: number): Buffer {
  return width === 2 ? bytes.swap16() : width === 4 ? bytes.swap32() : bytes;
}

export async function readDataSector(file: FileHandle, sector: number, mode: CdMode): Promise<Buffer> {
  const bytes = await readBytes(file, sector * RAW_SECTOR, RAW_SECTOR);
  if (!isForm1(bytes, mode)) throw new RetroError('ADAPTER_UNAVAILABLE', 'Sector does not use the declared data layout');
  return bytes;
}

export async function readLogical(file: FileHandle, media: Media, offset: number, size: number): Promise<Buffer> {
  if (media.rawMode) {
    const payload = payloadStart(media.rawMode);
    const parts: Buffer[] = [];
    for (let pos = offset; pos < offset + size;) {
      const sector = Math.floor(pos / SECTOR);
      const index = pos % SECTOR;
      const length = Math.min(SECTOR - index, offset + size - pos);
      const bytes = await readDataSector(file, sector, media.rawMode);
      parts.push(bytes.subarray(payload + index, payload + index + length));
      pos += length;
    }
    return Buffer.concat(parts);
  }
  const width = wordSize(media);
  const from = Math.floor(offset / width) * width;
  const end = Math.ceil((offset + size) / width) * width;
  const data = await readBytes(file, from, end - from);
  return swapWords(data, width).subarray(offset - from, offset - from + size);
}

export function isPs3Asset(path: string): boolean {
  return path.startsWith('PS3_GAME/USRDIR/') && !/\.(?:SELF|SPRX|EDAT|SDAT|PUP|SFO|BIN)$/.test(path);
}

export async function checkSlots(file: FileHandle, media: Media, profile: RetroProfile, size: number): Promise<void> {
  const ids = new Set<string>();
  const folders = new Map<string, Map<string, Extent>>();
  let end = media.protectedHeader ?? 0;
  for (const slot of [...profile.slots].sort((a, b) => a.offset - b.offset)) {
    const limit = slot.offset + slot.capacity;
    const bad = (message: string) => new RetroError('VALIDATION_FAILED', message, slot.id);
    if (ids.has(slot.id) || slot.offset < end || limit > (media.prgEnd ?? size) || slot.terminated && slot.capacity < 2) {
      throw bad('Duplicate, overlapping or out-of-range slot');
    }
    if (media.snesHeader !== undefined && slot.offset < media.snesHeader + 64 && limit > media.snesHeader) {
      throw bad('Slot touches the SNES header');
    }
    if (media.iso) {
      const path = slot.file?.toUpperCase().split('/');
      if (!path || path.some((part) => !/^[A-Z0-9_.-]+$/.test(part) || part === '.' || part === '..')) {
        throw bad('Disc slots require a relative ISO9660 file');
      }
      let entry: Extent | undefined = media.iso.root;
      let key = '';
      for (const part of path) {
        if (!entry?.directory) break;
        let entries = folders.get(key);
        if (!entries) {
          entries = await directory(file, media.iso, entry);
          folders.set(key, entries);
        }
        entry = entries.get(part);
        key += '/' + part;
      }
      if (!entry || entry.directory || key !== '/' + path.join('/') || slot.offset < entry.lba * SECTOR
          || limit > entry.lba * SECTOR + entry.length || entry.lba < 17
          || (entry.lba + Math.ceil(entry.length / SECTOR)) * media.iso.stride > media.iso.bytes) throw bad('Slot outside the named ISO file');
      if (media.platform === 'ps3' && !isPs3Asset(key.slice(1))) {
        throw bad('PS3 slots require a readable asset under PS3_GAME/USRDIR');
      }
    } else if (slot.file) {
      throw bad('Cartridge slots use ROM offsets');
    }
    ids.add(slot.id);
    end = limit;
  }
}
