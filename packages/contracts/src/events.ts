import { z } from 'zod';
import { BfErrorSchema } from './base.js';
import { UsageSchema } from './provider.js';

export const PipelineEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('job.started'), jobId: z.string(), kind: z.string() }),
  z.object({ type: z.literal('batch.done'), jobId: z.string(), batchId: z.string(), usage: UsageSchema.optional() }),
  z.object({ type: z.literal('validation.issues'), jobId: z.string(), count: z.number().int().nonnegative() }),
  z.object({ type: z.literal('job.progress'), jobId: z.string(), progress: z.number().min(0).max(1) }),
  z.object({ type: z.literal('job.finished'), jobId: z.string(), ok: z.boolean(), error: BfErrorSchema.optional() }),
]);
export type PipelineEvent = z.infer<typeof PipelineEventSchema>;
