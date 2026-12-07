import { z } from 'zod';
import type { Segment } from './segment.js';
import type { ProjectManifest, GlossaryEntry, Character } from './project.js';

export const ValidationRuleIdSchema = z.enum([
  'protected-tokens', 'empty-target', 'untranslated-copy', 'line-breaks',
  'max-length', 'encoding', 'font-glyphs', 'glossary', 'whitespace', 'ai-review',
]);
export type ValidationRuleId = z.infer<typeof ValidationRuleIdSchema>;

export const ValidationIssueSchema = z.object({
  rule: ValidationRuleIdSchema,
  severity: z.enum(['error', 'warning']),
  message: z.string(),
  segmentId: z.string(),
  /** Proposed replacement for the whole target (AI review). Never applied without a human. */
  suggestion: z.string().optional(),
});
export type ValidationIssue = z.infer<typeof ValidationIssueSchema>;

/** Data available to rules (SPEC leaves it open; defined here). */
export interface ValidationContext {
  project: ProjectManifest;
  glossary: GlossaryEntry[];
  characters: Character[];
  /** Target file encoding when known (e.g. "utf-8", "cp1252"). */
  targetEncoding?: string;
  /** Game font charset when the adapter provides it. */
  fontCharset?: ReadonlySet<string>;
}

export interface ValidationRule {
  id: ValidationRuleId;
  appliesTo(seg: Segment, ctx: ValidationContext): boolean;
  check(seg: Segment, ctx: ValidationContext): ValidationIssue[];
}
