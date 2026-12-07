import { extractProtectedTokens } from '@babelforge/workspace';
import type { Segment, ValidationIssue, ValidationRule } from '@babelforge/contracts';

/** Verdadeiro se a fonte tem letras depois de remover tokens protegidos (números/símbolos/tokens não contam). */
function hasLetters(seg: Segment): boolean {
  let stripped = seg.source;
  for (const token of extractProtectedTokens(seg.source, seg.tokenProfile)) {
    stripped = stripped.replaceAll(token, ' ');
  }
  return /\p{L}/u.test(stripped);
}

/** warning: alvo idêntico à fonte, quando a fonte tem letras (provável cópia sem tradução). */
export const untranslatedCopyRule: ValidationRule = {
  id: 'untranslated-copy',
  appliesTo: (seg: Segment) => hasLetters(seg),
  check(seg: Segment): ValidationIssue[] {
    if (seg.target !== seg.source) return [];
    return [{
      rule: 'untranslated-copy',
      severity: 'warning',
      message: 'alvo é cópia idêntica da fonte',
      segmentId: seg.id,
    }];
  },
};
