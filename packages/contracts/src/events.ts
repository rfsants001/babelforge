import { z } from 'zod';
import { BfErrorSchema } from './base.js';
import { UsageSchema } from './provider.js';

export const PipelineEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('job.started'), jobId: z.string(), kind: z.string() }),
  z.object({ type: z.literal('stage.start'), jobId: z.string(), stage: z.string() }),
  z.object({ type: z.literal('stage.done'), jobId: z.string(), stage: z.string(), durationMs: z.number().nonnegative() }),
  z.object({ type: z.literal('stage.error'), jobId: z.string(), stage: z.string(), error: BfErrorSchema }),
  z.object({ type: z.literal('batch.done'), jobId: z.string(), batchId: z.string(), usage: UsageSchema.optional() }),
  z.object({ type: z.literal('provider.usage'), jobId: z.string(), usage: UsageSchema }),
  z.object({
    type: z.literal('translation.progress'), jobId: z.string(),
    ready: z.number().int().nonnegative(), total: z.number().int().nonnegative(), deferred: z.number().int().nonnegative(),
  }),
  z.object({ type: z.literal('validation.issues'), jobId: z.string(), count: z.number().int().nonnegative() }),
  z.object({ type: z.literal('job.progress'), jobId: z.string(), progress: z.number().min(0).max(1) }),
  z.object({ type: z.literal('job.finished'), jobId: z.string(), ok: z.boolean(), error: BfErrorSchema.optional() }),
]);
export type PipelineEvent = z.infer<typeof PipelineEventSchema>;
