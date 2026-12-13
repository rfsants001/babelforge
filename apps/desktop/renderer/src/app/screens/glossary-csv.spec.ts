import { describe, expect, it } from 'vitest';
import { makeGlossaryCsv, parseGlossaryCsv } from './glossary-csv';

describe('glossary CSV', () => {
  it('round trips accented text, quotes, multiline notes and spreadsheet formula-like terms', async () => {
    const entries = [
      { term: 'Arca, a "velha"', translation: 'Ônix', kind: 'item', caseSensitive: true, notes: 'Linha 1\r\nLinha 2' },
      { term: '+Dano', translation: '=bonus', kind: 'ui', caseSensitive: false },
      { term: "'-literal", kind: 'other', caseSensitive: false },
    ] as const;
    const csv = makeGlossaryCsv(entries);
    expect(csv).toContain("\"'+Dano\",\"'=bonus\"");
    expect(await parseGlossaryCsv(csv)).toEqual(entries);
  });

  it('supports spreadsheet semicolons, localized headers and keeping a term unchanged', async () => {
    expect(await parseGlossaryCsv('\uFEFFtermo;tradução\nFoulhorn;\nStone;"Pedra; da vila"\n')).toEqual([
      { term: 'Foulhorn', kind: 'other', caseSensitive: false },
      { term: 'Stone', translation: 'Pedra; da vila', kind: 'other', caseSensitive: false },
    ]);
  });

  it('identifies a malformed record instead of silently importing a partial file', async () => {
    await expect(parseGlossaryCsv('term,translation\nGood,Bom\nBroken,"half')).rejects.toMatchObject({ row: 3 });
    await expect(parseGlossaryCsv('anything,else\nGood,Bom')).rejects.toThrow('Invalid glossary CSV');
  });
});
