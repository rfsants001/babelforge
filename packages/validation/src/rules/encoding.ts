import type { Segment, ValidationContext, ValidationIssue, ValidationRule } from '@babelforge/contracts';

/**
 * Tabelas de code points representáveis por encoding de byte único.
 *
 * - `latin1` = ISO-8859-1 estrito: U+0000..U+00FF (sem a extensão 0x80..0x9F do WHATWG).
 * - `windows-1252` = CP1252: 0x00..0x7F, 0xA0..0xFF e os 27 mapeamentos de 0x80..0x9F
 *   (os bytes 0x81, 0x8D, 0x8F, 0x90, 0x9D não têm mapeamento e ficam fora).
 */
const LATIN1: ReadonlySet<number> = rangeSet([[0x00, 0xff]]);

const CP1252: ReadonlySet<number> = (() => {
  // Mapeamentos de 0x80..0x9F; `undefined` = byte sem caractere.
  const high: (number | undefined)[] = [
    0x20ac, undefined, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021,
    0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, undefined, 0x017d, undefined,
    undefined, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014,
    0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, undefined, 0x017e, 0x0178,
  ];
  const set = rangeSet([[0x00, 0x7f], [0xa0, 0xff]]);
  for (const cp of high) if (cp !== undefined) set.add(cp);
  return set;
})();

function rangeSet(ranges: [number, number][]): Set<number> {
  const set = new Set<number>();
  for (const [lo, hi] of ranges) for (let cp = lo; cp <= hi; cp++) set.add(cp);
  return set;
}

const TABLES: Readonly<Record<string, ReadonlySet<number>>> = {
  'windows-1252': CP1252,
  cp1252: CP1252,
  latin1: LATIN1,
  'iso-8859-1': LATIN1,
};

function encodingFor(segment: Segment, ctx: ValidationContext): string {
  return (segment.context.targetEncoding ?? ctx.targetEncoding ?? '').trim().toLowerCase();
}

/** Checks the text that will be written to the destination file. */
export const encodingRule: ValidationRule = {
  id: 'encoding',
  appliesTo(segment, ctx) {
    const encoding = encodingFor(segment, ctx);
    return encoding === 'utf-8' || encoding === 'utf-16le' || Object.hasOwn(TABLES, encoding);
  },
  check(seg, ctx): ValidationIssue[] {
    const encoding = encodingFor(seg, ctx);
    const table = Object.hasOwn(TABLES, encoding) ? TABLES[encoding] : undefined;
    if (!table && encoding !== 'utf-8' && encoding !== 'utf-16le') return [];
    let target: string;
    try {
      target = ctx.prepareExportTarget?.(seg) ?? seg.target;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return [{ rule: 'encoding', severity: 'error', message, segmentId: seg.id }];
    }
    const bad = new Set<string>();
    for (const ch of target) {
      const cp = ch.codePointAt(0)!;
      const representable = table ? table.has(cp) : cp < 0xd800 || cp > 0xdfff;
      if (!representable) bad.add(ch);
    }
    if (bad.size === 0) return [];
    const list = [...bad].map((c) => `${c} (U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')})`);
    return [{
      rule: 'encoding',
      severity: 'error',
      message: `caracteres não representáveis em ${encoding}: ${list.join(', ')}`,
      segmentId: seg.id,
    }];
  },
};
