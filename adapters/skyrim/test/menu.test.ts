import { expect, it } from 'vitest';
import { parseMenuTable, writeMenuTable } from '../src/menu.js';

const utf16 = (text: string) => Buffer.from('\uFEFF' + text, 'utf16le');

it('round trips a UTF-16 menu with case variants, repeated keys and mixed newlines', () => {
  const text = '$PLAY\tPlay\r\n$Play\tPlay Again\n$PLAY\t\tAnother Label\r\n; comment\r\n';
  const table = parseMenuTable(utf16(text));
  expect(new Set(table.entries.map((entry) => entry.id)).size).toBe(3);
  expect(writeMenuTable(table, new Map())).toEqual(utf16(text));
  const result = writeMenuTable(table, new Map([[table.entries[1]!.id, 'Jogar de novo']]));
  expect(result).toEqual(utf16(text.replace('Play Again', 'Jogar de novo')));
});

it('rejects invalid encodings and labels that could add a new menu entry', () => {
  expect(() => parseMenuTable(Buffer.from('$PLAY\tPlay', 'utf8'))).toThrow(/UTF-16LE/);
  const table = parseMenuTable(utf16('$PLAY\tPlay'));
  expect(() => writeMenuTable(table, new Map([[table.entries[0]!.id, 'Jogar\n$PLAY\tInvalid']]))).toThrow(/line breaks/);
});
