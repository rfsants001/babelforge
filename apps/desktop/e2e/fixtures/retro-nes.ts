// Original test cartridge. The 6502 copies a NUL-terminated label into the PPU and mirrors it in RAM.
export const LABEL_OFFSET = 16 + 0x200;
export const LABEL_ADDRESS = 0x0400;
export const READY_ADDRESS = 0x10;

const GLYPHS: Readonly<Record<string, readonly number[]>> = {
  A: [14, 17, 17, 31, 17, 17, 17],
  C: [14, 17, 16, 16, 16, 17, 14],
  I: [14, 4, 4, 4, 4, 4, 14],
  N: [17, 25, 25, 21, 19, 19, 17],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
};

export function createNesFixture(): Buffer {
  const header = Buffer.from([0x4e, 0x45, 0x53, 0x1a, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const program = Buffer.alloc(16 * 1024);
  const video = Buffer.alloc(8 * 1024);
  const code: number[] = [];
  const write = (...bytes: number[]) => code.push(...bytes);
  const branch = (opcode: number, label: number) => write(opcode, (label - code.length - 2) & 255);
  const load = (value: number) => write(0xa9, value); // LDA #value
  const store = (address: number) => write(0x8d, address & 255, address >>> 8); // STA address
  const address = (value: number) => {
    load(value >>> 8);
    store(0x2006);
    load(value & 255);
    store(0x2006);
  };
  const waitForVblank = () => {
    const start = code.length;
    write(0x2c, 0x02, 0x20); // BIT PPUSTATUS
    branch(0x10, start); // BPL
  };

  write(0x78, 0xd8, 0xa2, 0xff, 0x9a); // SEI, CLD, LDX #255, TXS
  load(0);
  store(0x2000);
  store(0x2001);
  waitForVblank();
  waitForVblank();
  address(0x3f00);
  for (const color of [0x0f, 0x30, 0x0f, 0x0f]) {
    load(color);
    store(0x2007);
  }
  address(0x2000);
  load(0);
  write(0xa2, 0, 0xa0, 4); // LDX #0, LDY #4
  const clear = code.length;
  store(0x2007);
  write(0xe8); // INX
  branch(0xd0, clear);
  write(0x88); // DEY
  branch(0xd0, clear);

  address(0x21cc);
  write(0xa2, 0);
  const print = code.length;
  write(0xbd, 0x00, 0x82); // LDA $8200,X
  const done = code.length;
  write(0xf0, 0); // BEQ
  store(0x2007);
  write(0x9d, LABEL_ADDRESS & 255, LABEL_ADDRESS >>> 8, 0xe8); // STA $0400,X, INX
  branch(0xd0, print);
  code[done + 1] = code.length - done - 2;

  load(0);
  store(0x2005);
  store(0x2005);
  store(0x2000);
  load(0x08);
  store(0x2001);
  load(0x42);
  store(READY_ADDRESS);
  const idle = 0x8000 + code.length;
  write(0x4c, idle & 255, idle >>> 8); // JMP idle

  Buffer.from(code).copy(program);
  program.write('START', LABEL_OFFSET - header.length);
  program.writeUInt16LE(idle, 0x3ffa); // NMI
  program.writeUInt16LE(0x8000, 0x3ffc); // RESET
  program.writeUInt16LE(idle, 0x3ffe); // IRQ

  for (const [letter, rows] of Object.entries(GLYPHS)) {
    rows.forEach((row, line) => { video[letter.charCodeAt(0) * 16 + line] = row << 2; });
  }
  return Buffer.concat([header, program, video]);
}
