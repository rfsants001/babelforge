import type { Segment, ValidationIssue, ValidationRule } from '@babelforge/contracts';

/**
 * warning: a revisão por IA (T-053) marcou este alvo para correção. Só vale enquanto o alvo for o mesmo
 * que foi revisado: editar ou retraduzir o segmento torna a revisão obsoleta e o aviso some.
 * A sugestão nunca é aplicada sozinha; ela vai na issue para uma pessoa aceitar no editor.
 */
export const aiReviewRule: ValidationRule = {
  id: 'ai-review',
  appliesTo: (seg: Segment) => seg.aiReview?.verdict === 'fix' && seg.aiReview.target === seg.target,
  check(seg: Segment): ValidationIssue[] {
    const review = seg.aiReview;
    if (!review) return [];
    return [
      {
        rule: 'ai-review',
        severity: 'warning',
        segmentId: seg.id,
        message: `revisão por IA (${review.by}): ${review.comment ?? 'tradução pode ser melhorada'}`,
        ...(review.suggestion !== undefined ? { suggestion: review.suggestion } : {}),
      },
    ];
  },
};
