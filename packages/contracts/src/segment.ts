import { z } from 'zod';
import { Sha256Schema } from './base.js';
import { ValidationIssueSchema } from './validation.js';

export const SegmentStatusSchema = z.enum([
  'untranslated', 'draft', 'translated', 'reviewed', 'blocked', 'stale', 'orphaned',
]);
export type SegmentStatus = z.infer<typeof SegmentStatusSchema>;

export const TokenProfileSchema = z.enum(['default', 'rpgmaker', 'renpy', 'unreal', 'unity-rich-text']);
export type TokenProfile = z.infer<typeof TokenProfileSchema>;

export const SegmentContextSchema = z.object({
  file: z.string(), // relative to installDir
  key: z.string().optional(),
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
  note: z.string().optional(),
});
export type Segment = z.infer<typeof SegmentSchema>;
