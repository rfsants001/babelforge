import type { GlossaryEntry } from '../core/core.service';

export const GLOSSARY_CSV_MAX_BYTES = 5 * 1024 * 1024;
export const GLOSSARY_MAX_TERMS = 5000;

const FIELDS = ['term', 'translation', 'kind', 'caseSensitive', 'notes'] as const;
const dangerousCell = /^'*(?:[\t\r\n]|[ \t]*[=+\-@])/u;

export class GlossaryCsvError extends Error {
  constructor(readonly row?: number) {
    super('Invalid glossary CSV');
  }
}

function readRows(text: string, separator: ',' | ';'): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let state: 'start' | 'plain' | 'quoted' | 'closed' = 'start';

  const finishField = () => {
    row.push(field);
    field = '';
    state = 'start';
  };
  const finishRow = () => {
    finishField();
    rows.push(row);
    row = [];
    if (rows.length > GLOSSARY_MAX_TERMS + 1) throw new GlossaryCsvError();
  };

  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (state === 'quoted') {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else state = 'closed';
      continue;
    }
    if (char === separator) {
      finishField();
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      finishRow();
    } else if (char === '"' && state === 'start') {
      state = 'quoted';
    } else if (char === '"' || state === 'closed') {
      throw new GlossaryCsvError(rows.length + 1);
    } else {
      state = 'plain';
      field += char;
    }
  }

  if (state === 'quoted') throw new GlossaryCsvError(rows.length + 1);
  if (row.length || state !== 'start') finishRow();
  return rows;
}

function fold(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
}

export async function parseGlossaryCsv(text: string): Promise<GlossaryEntry[]> {
  const { GlossaryEntrySchema } = await import('@babelforge/contracts');
  const content = text.replace(/^\uFEFF/u, '');
  const header = content.split(/\r\n|\r|\n/u, 1)[0] ?? '';
  const separator = header.includes(';') && !header.includes(',') ? ';' : ',';
  const [columns, ...rows] = readRows(content, separator);
  const normalized = columns?.map(fold) ?? [];
  const find = (...names: string[]) => normalized.findIndex((name) => names.includes(name));
  const term = find('term', 'termo', 'source', 'original');
  const translation = find('translation', 'traducao', 'target');
  const kind = find('kind', 'tipo');
  const caseSensitive = find('casesensitive', 'case sensitive');
  const notes = find('notes', 'notas', 'note');
  const exported = normalized.join(',') === FIELDS.map(fold).join(',');
  if (term < 0 || translation < 0) throw new GlossaryCsvError();

  return rows.flatMap((row, index) => {
    if (row.every((cell) => !cell.trim())) return [];
    if (row.length !== normalized.length) throw new GlossaryCsvError(index + 2);
    const cell = (column: number): string => {
      const value = row[column] ?? '';
      return exported && value.startsWith("'") && dangerousCell.test(value.slice(1)) ? value.slice(1) : value;
    };
    const casing = fold(cell(caseSensitive));
    const sensitive = ['true', '1', 'sim'].includes(casing);
    if (!sensitive && !['false', '0', 'nao', ''].includes(casing)) throw new GlossaryCsvError(index + 2);
    const parsed = GlossaryEntrySchema.safeParse({
      term: cell(term).trim(),
      translation: cell(translation).trim() || undefined,
      notes: cell(notes) || undefined,
      caseSensitive: sensitive,
      kind: fold(cell(kind)) || 'other',
    });
    if (!parsed.success) throw new GlossaryCsvError(index + 2);
    return [parsed.data];
  });
}

export function makeGlossaryCsv(entries: readonly GlossaryEntry[]): string {
  const escape = (value: string) => '"' + (dangerousCell.test(value) ? "'" : '') + value.replaceAll('"', '""') + '"';
  return '\uFEFF' + [FIELDS.join(','), ...entries.map((entry) =>
    [entry.term, entry.translation ?? '', entry.kind, String(entry.caseSensitive), entry.notes ?? ''].map(escape).join(',')),
  ].join('\r\n') + '\r\n';
}
