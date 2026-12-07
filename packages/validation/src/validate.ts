import type { Segment, ValidationContext, ValidationIssue, ValidationRule } from '@babelforge/contracts';
import { protectedTokensRule } from './rules/protected-tokens.js';
import { emptyTargetRule } from './rules/empty-target.js';
import { untranslatedCopyRule } from './rules/untranslated-copy.js';
import { lineBreaksRule } from './rules/line-breaks.js';
import { encodingRule } from './rules/encoding.js';

/** Regras determinísticas do MVP (T-024). */
export const defaultRules: readonly ValidationRule[] = [
  protectedTokensRule,
  emptyTargetRule,
  untranslatedCopyRule,
  lineBreaksRule,
  encodingRule,
];

/**
 * Um segmento "tem alvo" quando o alvo não é string vazia ou quando seu status
 * já saiu de `untranslated` (ex.: draft com alvo vazio é inválido e deve ser pego).
 */
function hasTarget(seg: Segment): boolean {
  return seg.target !== '' || seg.status !== 'untranslated';
}

/** Roda as regras sobre os segmentos com alvo. Não muta os segmentos. */
export function validateSegments(
  segments: readonly Segment[],
  ctx: ValidationContext,
  rules: readonly ValidationRule[] = defaultRules,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const seg of segments) {
    if (!hasTarget(seg)) continue;
    for (const rule of rules) {
      if (!rule.appliesTo(seg, ctx)) continue;
      issues.push(...rule.check(seg, ctx));
    }
  }
  return issues;
}

/** true se há algum issue de severidade `error` (bloqueia apply). */
export function hasBlockingIssues(issues: readonly ValidationIssue[]): boolean {
  return issues.some((i) => i.severity === 'error');
}
