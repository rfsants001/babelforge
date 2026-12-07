import type { GlossaryEntry, Segment, ValidationContext, ValidationIssue, ValidationRule } from '@babelforge/contracts';

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Ocorrência como palavra inteira (letras/dígitos não colam no termo), respeitando `caseSensitive`. */
export function containsTerm(text: string, term: string, caseSensitive: boolean): boolean {
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escape(term.normalize('NFC'))}(?![\\p{L}\\p{N}])`, caseSensitive ? 'u' : 'iu');
  return re.test(text.normalize('NFC'));
}

function check(seg: Segment, entry: GlossaryEntry): ValidationIssue | undefined {
  if (!containsTerm(seg.source, entry.term, entry.caseSensitive)) return undefined;
  if (entry.translation === undefined) {
    if (containsTerm(seg.target, entry.term, entry.caseSensitive)) return undefined;
    return { rule: 'glossary', severity: 'warning', segmentId: seg.id, message: `glossário: "${entry.term}" não deve ser traduzido` };
  }
  // A tradução fixa pode flexionar (plural, gênero); por isso é aviso, não erro.
  if (containsTerm(seg.target, entry.translation, false)) return undefined;
  return {
    rule: 'glossary',
    severity: 'warning',
    segmentId: seg.id,
    message: `glossário: "${entry.term}" deveria virar "${entry.translation}"`,
  };
}

/** warning: termo do glossário presente na fonte, mas sem a tradução fixa (ou traduzido quando não devia). */
export const glossaryRule: ValidationRule = {
  id: 'glossary',
  appliesTo: (seg: Segment, ctx: ValidationContext) => ctx.glossary.length > 0 && seg.target !== '',
  check(seg: Segment, ctx: ValidationContext): ValidationIssue[] {
    return ctx.glossary.map((e) => check(seg, e)).filter((i): i is ValidationIssue => i !== undefined);
  },
};
