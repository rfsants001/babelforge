import type { GlossaryEntry, Segment, ValidationContext, ValidationIssue, ValidationRule } from '@babelforge/contracts';

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const termRegex = (term: string, caseSensitive: boolean, global = false): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escape(term.normalize('NFC'))}(?![\\p{L}\\p{N}])`, `${caseSensitive ? '' : 'i'}u${global ? 'g' : ''}`);

/** Ocorrência como palavra inteira (letras/dígitos não colam no termo), respeitando `caseSensitive`. */
export function containsTerm(text: string, term: string, caseSensitive: boolean): boolean {
  return termRegex(term, caseSensitive).test(text.normalize('NFC'));
}

/** Apaga (com espaços) as ocorrências do termo, para que termos menores contidos nele não sejam cobrados de novo. */
const maskTerm = (text: string, entry: GlossaryEntry): string =>
  text.replace(termRegex(entry.term, entry.caseSensitive, true), (m) => ' '.repeat(m.length));

function check(seg: Segment, source: string, entry: GlossaryEntry): ValidationIssue | undefined {
  if (!containsTerm(source, entry.term, entry.caseSensitive)) return undefined;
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
    // Termo mais longo primeiro: "Hero of Ashford" (não traduzir) cobre o "Hero" de dentro dele.
    const entries = [...ctx.glossary].sort((a, b) => b.term.length - a.term.length);
    let source = seg.source.normalize('NFC');
    const issues: ValidationIssue[] = [];
    for (const e of entries) {
      const issue = check(seg, source, e);
      if (issue) issues.push(issue);
      source = maskTerm(source, e);
    }
    return issues;
  },
};
