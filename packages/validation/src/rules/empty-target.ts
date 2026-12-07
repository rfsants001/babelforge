import type { Segment, ValidationIssue, ValidationRule } from '@babelforge/contracts';

/** error: alvo vazio ou só com espaços quando a fonte tem conteúdo. */
export const emptyTargetRule: ValidationRule = {
  id: 'empty-target',
  appliesTo: () => true,
  check(seg: Segment): ValidationIssue[] {
    if (seg.source.trim() === '' || seg.target.trim() !== '') return [];
    return [{
      rule: 'empty-target',
      severity: 'error',
      message: 'tradução vazia para um texto de origem não vazio',
      segmentId: seg.id,
    }];
  },
};
