import { DATA_SECTOR, RAW_SECTOR, payloadStart, updateSector, type CdMode } from './retro-cd.js';
import { createHash } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import { crc32 } from 'node:zlib';
import type { RetroImage } from '@babelforge/contracts';
import { detectMedia, readDataSector, readLogical, RetroError, swapWords, wordSize } from './retro-media.js';

export type Edit = { offset: number; data: Buffer };

function bpsNumber(value: number): Buffer {
  const out = [];
  while (value >= 128) {
    out.push(value % 128);
    value = Math.floor(value / 128) - 1;
  }
  return Buffer.from([...out, value + 128]);
}

function vcdNumber(value: number): Buffer {
  const out = [value % 128];
  for (value = Math.floor(value / 128); value; value = Math.floor(value / 128)) out.unshift(128 + value % 128);
  return Buffer.from(out);
}

function little32(value: number): Buffer {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(value);
  return out;
}

export function buildBps(size: number, edits: readonly Edit[], sourceCrc: number, targetCrc: number): Buffer {
  const parts = [Buffer.from('BPS1'), bpsNumber(size), bpsNumber(size), bpsNumber(0)];
  let pos = 0;
  for (const edit of edits) {
    if (edit.offset > pos) parts.push(bpsNumber((edit.offset - pos - 1) * 4));
    parts.push(bpsNumber((edit.data.length - 1) * 4 + 1), edit.data);
    pos = edit.offset + edit.data.length;
  }
  if (pos < size) parts.push(bpsNumber((size - pos - 1) * 4));
  const body = Buffer.concat([...parts, little32(sourceCrc), little32(targetCrc)]);
  return Buffer.concat([body, little32(crc32(body))]);
}

const VCD_HEADER = Buffer.from([0xd6, 0xc3, 0xc4, 0, 0]);
const VCD_SOURCE = Buffer.from([1]);
const COPY = Buffer.from([19]); // Default table, SELF mode with a variable size.
const ADD = Buffer.from([1]);

function vcdWindow(start: number, length: number, edits: readonly Edit[]): Buffer {
  const data: Buffer[] = [];
  const instructions: Buffer[] = [];
  const addresses: Buffer[] = [];
  let pos = 0;
  const copy = (until: number) => {
    if (until > pos) {
      instructions.push(COPY, vcdNumber(until - pos));
      addresses.push(vcdNumber(pos));
    }
  };
  for (const edit of edits) {
    const from = Math.max(start, edit.offset);
    const to = Math.min(start + length, edit.offset + edit.data.length);
    copy(from - start);
    instructions.push(ADD, vcdNumber(to - from));
    data.push(edit.data.subarray(from - edit.offset, to - edit.offset));
    pos = to - start;
  }
  copy(length);
  const sections = [Buffer.concat(data), Buffer.concat(instructions), Buffer.concat(addresses)];
  const window = Buffer.concat([vcdNumber(length), Buffer.from([0]), ...sections.map((s) => vcdNumber(s.length)), ...sections]);
  return Buffer.concat([VCD_SOURCE, vcdNumber(length), vcdNumber(start), vcdNumber(window.length), window]);
}

function overlay(bytes: Buffer, start: number, edits: readonly Edit[]): Buffer {
  for (const { offset, data } of edits) {
    const from = Math.max(start, offset);
    const to = Math.min(start + bytes.length, offset + data.length);
    if (from < to) data.copy(bytes, from - start, from - offset, to - offset);
  }
  return bytes;
}

function checksumSnes(data: Buffer): number {
  const power = 2 ** Math.floor(Math.log2(data.length));
  const head = data.subarray(0, power).reduce((sum, byte) => sum + byte, 0);
  if (data.length === power) return head;
  const tail = data.subarray(power);
  const mirroredLength = 2 ** Math.ceil(Math.log2(tail.length));
  return head + checksumSnes(tail) * (power / mirroredLength);
}

const N64_CIC = new Map([
  [0x6170a4a1, 6102], [0x90bb6cb5, 6102], [0x009e9ea3, 6102], [0x0b050ee0, 6103], [0x98bc2c86, 6105], [0xacc8580a, 6106],
]);
const CIC_SEEDS: Record<number, number> = { 6102: 0xf8ca4ddc, 6103: 0xa3886759, 6105: 0xdf26f436, 6106: 0x1fea617a };
const N64_CHECKSUM_END = 0x101000;

function n64Checksum(data: Buffer): Buffer {
  const cic = N64_CIC.get(crc32(data.subarray(0x40, 0x1000)));
  if (!cic) throw new RetroError('ADAPTER_UNAVAILABLE', 'Unknown N64 CIC for changes in the boot checksum region');
  let a = CIC_SEEDS[cic]!;
  let b = a;
  let c = a;
  let d = a;
  let e = a;
  let f = a;
  for (let offset = 0x1000; offset < N64_CHECKSUM_END; offset += 4) {
    const word = data.readUInt32BE(offset);
    if (a + word > 0xffffffff) b = (b + 1) >>> 0;
    a = (a + word) >>> 0;
    c ^= word;
    const bits = word & 31;
    const rotated = ((word << bits) | (word >>> ((32 - bits) & 31))) >>> 0;
    d = (d + rotated) >>> 0;
    e = (e ^ (e > word ? rotated : a ^ word)) >>> 0;
    const mix = cic === 6105 ? data.readUInt32BE(0x750 + (offset & 0xff)) : d;
    f = (f + ((mix ^ word) >>> 0)) >>> 0;
  }
  const dataOut = Buffer.alloc(8);
  const combine = (x: number, y: number, z: number): number =>
    (cic === 6103 ? (x ^ y) + z : cic === 6106 ? Math.imul(x, y) + z : x ^ y ^ z) >>> 0;
  dataOut.writeUInt32BE(combine(a, b, c));
  dataOut.writeUInt32BE(combine(d, e, f), 4);
  return dataOut;
}

async function prepareRaw(file: FileHandle, mode: CdMode, edits: readonly Edit[]): Promise<Edit[]> {
  const sectors = new Map<number, Buffer>();
  const payload = payloadStart(mode);
  for (const edit of edits) {
    for (let written = 0; written < edit.data.length;) {
      const pos = edit.offset + written;
      const lba = Math.floor(pos / DATA_SECTOR);
      const index = pos % DATA_SECTOR;
      const length = Math.min(DATA_SECTOR - index, edit.data.length - written);
      let buffer = sectors.get(lba);
      if (!buffer) {
        buffer = await readDataSector(file, lba, mode);
        sectors.set(lba, buffer);
      }
      edit.data.copy(buffer, payload + index, written, written + length);
      written += length;
    }
  }
  const physical: Edit[] = [];
  for (const [lba, data] of sectors) {
    const original = await readDataSector(file, lba, mode);
    updateSector(data, mode);
    for (let i = 0; i < RAW_SECTOR;) {
      const from = i;
      while (i < RAW_SECTOR && original[i] !== data[i]) i++;
      if (from === i) i++;
      else physical.push({ offset: lba * RAW_SECTOR + from, data: data.subarray(from, i) });
    }
  }
  return physical;
}

export async function prepareEdits(file: FileHandle, image: RetroImage, logical: Edit[]): Promise<Edit[]> {
  const media = await detectMedia(file, image.bytes);
  const edits = [...logical].sort((a, b) => a.offset - b.offset);
  if (media.rawMode) return prepareRaw(file, media.rawMode, edits);
  if (media.platform === 'n64' && edits.some((e) => e.offset < N64_CHECKSUM_END)) {
    if (image.bytes < N64_CHECKSUM_END) throw new RetroError('ADAPTER_UNAVAILABLE', 'Incomplete N64 boot checksum region');
    const data = overlay(await readLogical(file, media, 0, N64_CHECKSUM_END), 0, edits);
    edits.unshift({ offset: 16, data: n64Checksum(data) });
  }
  const snesHeader = media.snesHeader;
  if (media.platform === 'megadrive' || media.platform === 'gb' || snesHeader !== undefined) {
    if (image.bytes > 16 * 1024 * 1024) throw new RetroError('ADAPTER_UNAVAILABLE', 'Cartridge image exceeds checksum size limit');
    const data = overlay(await readLogical(file, media, 0, image.bytes), 0, edits);
    const check = Buffer.alloc(snesHeader === undefined ? 2 : 4);
    let offset: number;
    if (snesHeader !== undefined) {
      offset = snesHeader + 28;
      data.set([255, 255, 0, 0], offset);
      const rom = data.subarray(media.protectedHeader ?? 0);
      const sum = checksumSnes(rom) & 0xffff;
      check.writeUInt16LE(sum ^ 0xffff);
      check.writeUInt16LE(sum, 2);
    } else if (media.platform === 'megadrive') {
      offset = 0x18e;
      let sum = 0;
      for (let i = 0x200; i < data.length; i += 2) sum += data.readUInt16BE(i);
      check.writeUInt16BE(sum & 0xffff);
    } else {
      offset = 0x14e;
      data.fill(0, offset, offset + 2);
      check.writeUInt16BE(data.reduce((sum, byte) => sum + byte, 0) & 0xffff);
    }
    edits.push({ offset, data: check });
    edits.sort((a, b) => a.offset - b.offset);
  }

  const width = wordSize(media);
  if (width === 1) return edits;
  const physical: Edit[] = [];
  for (let index = 0; index < edits.length;) {
    const first = edits[index]!;
    const start = Math.floor(first.offset / width) * width;
    let end = Math.ceil((first.offset + first.data.length) / width) * width;
    let next = index + 1;
    while (next < edits.length && edits[next]!.offset < end) {
      const edit = edits[next++]!;
      end = Math.max(end, Math.ceil((edit.offset + edit.data.length) / width) * width);
    }
    const data = overlay(await readLogical(file, media, start, end - start), start, edits.slice(index, next));
    physical.push({ offset: start, data: swapWords(data, width) });
    index = next;
  }
  return physical;
}

const WINDOW = 4 * 1024 * 1024;

export async function writeOutput(
  source: FileHandle, image: RetroImage, edits: readonly Edit[], outputPath: string, patchPath: string,
): Promise<string> {
  const target = await open(outputPath, 'wx');
  const inputSha = createHash('sha256');
  const targetSha = createHash('sha256');
  try {
    const patch = await open(patchPath, 'wx');
    try {
      const vcd = image.patch === 'xdelta';
      if (vcd) await patch.writeFile(VCD_HEADER);
      let sourceCrc = 0;
      let targetCrc = 0;
      let offset = 0;
      let index = 0;
      const sourceStream = source.createReadStream({ start: 0, autoClose: false, highWaterMark: WINDOW });
      for await (const chunk of sourceStream) {
        const bytes = chunk as Buffer;
        inputSha.update(bytes);
        if (!vcd) sourceCrc = crc32(bytes, sourceCrc);
        const overlap: Edit[] = [];
        for (let i = index; i < edits.length && edits[i]!.offset < offset + bytes.length; i++) {
          const edit = edits[i]!;
          overlap.push(edit);
          if (edit.offset + edit.data.length <= offset + bytes.length) index++;
        }
        if (vcd) await patch.writeFile(vcdWindow(offset, bytes.length, overlap));
        overlay(bytes, offset, overlap);
        targetSha.update(bytes);
        if (!vcd) targetCrc = crc32(bytes, targetCrc);
        await target.writeFile(bytes);
        offset += bytes.length;
      }
      if (offset !== image.bytes || inputSha.digest('hex') !== image.sha256) {
        throw new RetroError('SOURCE_HASH_MISMATCH', 'Console image changed after import');
      }
      if (!vcd) await patch.writeFile(buildBps(image.bytes, edits, sourceCrc, targetCrc));
    } finally {
      await patch.close();
    }
  } finally {
    await target.close();
  }
  return targetSha.digest('hex');
}
