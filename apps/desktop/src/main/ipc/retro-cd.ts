
export type CdMode = 1 | 2;
export const RAW_SECTOR = 2352;
export const DATA_SECTOR = 2048;
const SYNC = Buffer.from([0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0]);
export const payloadStart = (mode: CdMode): number => mode === 1 ? 16 : 24;

export function isForm1(sector: Buffer, mode: CdMode): boolean {
  return sector.length === RAW_SECTOR && SYNC.equals(sector.subarray(0, 12)) && sector[15] === mode
    && (mode === 1 || (sector[18]! & 32) === 0 && sector.subarray(16, 20).equals(sector.subarray(20, 24)));
}

const edc = new Uint32Array(256);
const multiply = new Uint8Array(256);
const divide = new Uint8Array(256);
for (let i = 0; i < 256; i++) {
  let value = i;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xd8018001 : 0);
  edc[i] = value >>> 0;
  const doubled = (i << 1) ^ (i & 128 ? 0x11d : 0);
  multiply[i] = doubled;
  divide[i ^ doubled] = i;
}

function parity(sector: Buffer, count: number, words: number, multiplier: number, stride: number, dest: number): void {
  for (let major = 0; major < count; major++) {
    let index = (major >> 1) * multiplier + (major & 1);
    let a = 0;
    let b = 0;
    for (let minor = 0; minor < words; minor++) {
      const byte = sector[12 + index]!;
      a = multiply[a ^ byte]!;
      b ^= byte;
      index = (index + stride) % (count * words);
    }
    a = divide[multiply[a]! ^ b]!;
    sector[dest + major] = a;
    sector[dest + major + count] = a ^ b;
  }
}

export function updateSector(sector: Buffer, mode: CdMode): void {
  const offset = payloadStart(mode) + DATA_SECTOR;
  let sum = 0;
  for (let i = mode === 1 ? 0 : 16; i < offset; i++) sum = (sum >>> 8) ^ edc[(sum ^ sector[i]!) & 255]!;
  sector.writeUInt32LE(sum >>> 0, offset);
  if (mode === 1) sector.fill(0, 0x814, 0x81c);
  const address = sector.readUInt32LE(12);
  if (mode === 2) sector.fill(0, 12, 16);
  parity(sector, 86, 24, 2, 86, 0x81c);
  parity(sector, 52, 43, 86, 88, 0x8c8);
  if (mode === 2) sector.writeUInt32LE(address, 12);
}
