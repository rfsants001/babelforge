import { open, type FileHandle } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';

const MAX_INDEX = 32 * 1024 * 1024;
const MAX_TABLE = 32 * 1024 * 1024;
const TOGGLE_COMPRESSION = 0x40000000;

async function read(file: FileHandle, offset: number, size: number, limit: number): Promise<Buffer> {
  if (size > limit || size < 0) throw new Error('BSA section exceeds supported size');
  const out = Buffer.allocUnsafe(size);
  let done = 0;
  while (done < size) {
    const { bytesRead } = await file.read(out, done, size - done, offset + done);
    if (bytesRead === 0) throw new Error('Truncated BSA section');
    done += bytesRead;
  }
  return out;
}

/** Reads requested entries from little-endian Skyrim Classic BSA v104 without extracting the archive. */
export async function readBsaTables(path: string, names: ReadonlySet<string>): Promise<Map<string, Buffer>> {
  const file = await open(path, 'r');
  try {
    const header = await read(file, 0, 36, 36);
    if (header.toString('latin1', 0, 4) !== 'BSA\0' || header.readUInt32LE(4) !== 104) {
      throw new Error('Only Skyrim Classic BSA v104 is supported');
    }
    const indexOffset = header.readUInt32LE(8);
    const flags = header.readUInt32LE(12);
    const folders = header.readUInt32LE(16);
    const entries = header.readUInt32LE(20);
    const folderNamesLength = header.readUInt32LE(24);
    const fileNamesLength = header.readUInt32LE(28);
    if ((flags & 0x43) !== 3 || indexOffset < 36) throw new Error('Unsupported BSA index flags');

    const records = folders * 16;
    const index = await read(file, indexOffset, records + folders + folderNamesLength + entries * 16 + fileNamesLength, MAX_INDEX);
    const fileNamesStart = index.length - fileNamesLength;
    const result = new Map<string, Buffer>();
    let fileNameOffset = fileNamesStart;
    let folderOffset = records;
    let seen = 0;
    for (let i = 0; i < folders; i++) {
      const count = index.readUInt32LE(i * 16 + 8);
      const folderLength = index[folderOffset++];
      if (!folderLength || folderOffset + folderLength + count * 16 > fileNamesStart || seen + count > entries) {
        throw new Error('Invalid BSA folder entry');
      }
      const folder = index.toString('latin1', folderOffset, folderOffset + folderLength - 1).toLowerCase().replaceAll('\\', '/');
      folderOffset += folderLength;
      for (let j = 0; j < count; j++, folderOffset += 16) {
        const end = index.indexOf(0, fileNameOffset);
        if (end < 0) throw new Error('Invalid BSA file name');
        const name = folder + '/' + index.toString('latin1', fileNameOffset, end).toLowerCase();
        fileNameOffset = end + 1;
        seen++;
        if (!names.has(name)) continue;
        if (result.has(name)) throw new Error('Duplicate BSA table: ' + name);
        const size = index.readUInt32LE(folderOffset + 8);
        if (size >>> 31) throw new Error('Unsupported BSA file flags');
        const offset = index.readUInt32LE(folderOffset + 12);
        if (offset < indexOffset + index.length) throw new Error('Invalid BSA data offset');
        let raw = await read(file, offset, size & (TOGGLE_COMPRESSION - 1), MAX_TABLE);
        if (flags & 0x100) {
          if (!raw.length || raw[0]! + 1 >= raw.length) throw new Error('Invalid BSA embedded file name');
          raw = raw.subarray(raw[0]! + 1);
        }
        const compressed = Boolean(flags & 4) !== Boolean(size & TOGGLE_COMPRESSION);
        if (compressed) {
          const decodedSize = raw.readUInt32LE(0);
          if (decodedSize > MAX_TABLE) throw new Error('Compressed BSA table exceeds supported size');
          raw = inflateSync(raw.subarray(4), { maxOutputLength: Math.max(1, decodedSize) });
          if (raw.length !== decodedSize) throw new Error('Invalid BSA uncompressed size');
        }
        result.set(name, raw);
      }
    }
    if (seen !== entries || folderOffset !== fileNamesStart || fileNameOffset !== index.length) {
      throw new Error('Invalid BSA directory size');
    }
    return result;
  } finally {
    await file.close();
  }
}
