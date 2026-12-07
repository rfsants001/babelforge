import { compareProtectedTokens } from '@babelforge/workspace';
import type { Segment, ValidationIssue, ValidationRule } from '@babelforge/contracts';

/** error: o alvo precisa ter exatamente os mesmos tokens protegidos da fonte (multiconjunto). */
export const protectedTokensRule: ValidationRule = {
  id: 'protected-tokens',
  appliesTo: () => true,
  check(seg: Segment): ValidationIssue[] {
    const cmp = compareProtectedTokens(seg.source, seg.target, seg.tokenProfile);
    if (cmp.ok) return [];
    const parts: string[] = [];
    if (cmp.missing.length > 0) parts.push(`faltando: ${cmp.missing.map((t) => JSON.stringify(t)).join(', ')}`);
    if (cmp.extra.length > 0) parts.push(`extras: ${cmp.extra.map((t) => JSON.stringify(t)).join(', ')}`);
    return [{
      rule: 'protected-tokens',
      severity: 'error',
      message: `tokens protegidos divergem da fonte (${parts.join('; ')})`,
      segmentId: seg.id,
    }];
  },
};
