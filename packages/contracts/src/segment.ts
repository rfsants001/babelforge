import { z } from 'zod';
import { Sha256Schema } from './base.js';
import { TargetEncodingSchema, ValidationIssueSchema } from './validation.js';

export const SegmentStatusSchema = z.enum([
  'untranslated', 'draft', 'translated', 'reviewed', 'blocked', 'stale', 'orphaned',
]);
export type SegmentStatus = z.infer<typeof SegmentStatusSchema>;

export const TokenProfileSchema = z.enum(['default', 'rpgmaker', 'renpy', 'unreal', 'unity-rich-text']);
export type TokenProfile = z.infer<typeof TokenProfileSchema>;

export const SegmentCategorySchema = z.enum(['menu', 'dialogue', 'description', 'other']);
export type SegmentCategory = z.infer<typeof SegmentCategorySchema>;

export const SegmentContextSchema = z.object({
  file: z.string(), // relative to installDir
  key: z.string().optional(),
  category: SegmentCategorySchema.optional(),
  /** Overrides the adapter default for this source file. */
  targetEncoding: TargetEncodingSchema.optional(),
  speaker: z.string().optional(),
  scene: z.string().optional(),
  maxLength: z.number().int().positive().optional(),
  notes: z.string().optional(),
});
export type SegmentContext = z.infer<typeof SegmentContextSchema>;

export const ExtractedSegmentSchema = z.object({
  id: z.string().min(1), // "<fileId>:<stable-key>"
  source: z.string(),
  context: SegmentContextSchema,
  tokenProfile: TokenProfileSchema,
});
export type ExtractedSegment = z.infer<typeof ExtractedSegmentSchema>;

/**
 * Verdict of the AI review stage (T-053). `target` is the text that was reviewed: once the target
 * changes (human edit, re-translation) the review is stale and no longer produces an issue.
 */
export const AiReviewSchema = z.object({
  by: z.string().min(1),
  verdict: z.enum(['ok', 'fix']),
  target: z.string(),
  suggestion: z.string().optional(),
  comment: z.string().optional(),
  at: z.string(),
});
export type AiReview = z.infer<typeof AiReviewSchema>;

/** One line of translations/<fileId>.jsonl. */
export const SegmentSchema = ExtractedSegmentSchema.extend({
  sourceHash: Sha256Schema,
  protectedTokens: z.array(z.string()), // recomputed from source, never trusted from file
  target: z.string(),
  status: SegmentStatusSchema,
  previousSource: z.string().optional(),
  translatedBy: z.string().optional(),
  reviewedBy: z.string().optional(),
  issues: z.array(ValidationIssueSchema).optional(),
  aiReview: AiReviewSchema.optional(),
  note: z.string().optional(),
  history: z.array(z.object({ target: z.string(), at: z.string() })).max(10).optional(),
});
export type Segment = z.infer<typeof SegmentSchema>;
