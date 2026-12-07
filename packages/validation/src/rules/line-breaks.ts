import type { Segment, ValidationIssue, ValidationRule } from '@babelforge/contracts';

/** Quebras de linha reais (não o `\n` escapado como texto). */
function countLineBreaks(text: string): number {
  return text.match(/\r\n|\r|\n/g)?.length ?? 0;
}

/** error: número de quebras de linha reais no alvo deve ser igual ao da fonte. */
export const lineBreaksRule: ValidationRule = {
  id: 'line-breaks',
  appliesTo: () => true,
  check(seg: Segment): ValidationIssue[] {
    const src = countLineBreaks(seg.source);
    const tgt = countLineBreaks(seg.target);
    if (src === tgt) return [];
    return [{
      rule: 'line-breaks',
      severity: 'error',
      message: `quebras de linha: fonte tem ${src}, alvo tem ${tgt}`,
      segmentId: seg.id,
    }];
  },
};
