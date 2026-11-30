import { z } from 'zod';

/** 选区 AI 的四类改写 + 续写 */
export const selectionRewriteModeSchema = z.enum([
  'continue', 'polish', 'expand', 'condense', 'rewrite',
]);

export const selectionRewriteToneSchema = z.enum(['concise', 'webnovel', 'literary']);

export const candidateSchema = z.object({
  candidate_id: z.string().uuid(),
  index: z.number().int().min(0).max(2),
  kind: z.enum(['insert', 'replace']),
  text: z.string().min(1),
  from: z.number().int().nonnegative(),
  to: z.number().int().nonnegative(),
  tokens: z.number().int().positive().optional(),
  finish_reason: z.enum(['stop', 'length', 'filtered']),
});

export const selectionRewriteRequestSchema = z.object({
  chapter_id: z.string().uuid(),
  work_id: z.string().uuid(),
  mode: selectionRewriteModeSchema,
  from: z.number().int().nonnegative(),
  to: z.number().int().nonnegative(),
  selection_text: z.string().max(4000),
  base_version: z.number().int().nonnegative(),
  window_before: z.string().max(2000).optional(),
  window_after: z.string().max(2000).optional(),
  tone: selectionRewriteToneSchema.optional(),
  ratio: z.number().min(0.3).max(2.5).optional(),
  candidates: z.number().int().min(1).max(3).default(1),
  client_request_id: z.string().uuid(),
});

export const selectionRewriteResponseSchema = z.object({
  task_id: z.string().uuid(),
});

export const selectionRewriteEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('queued'), seq: z.number().int(), task_id: z.string().uuid() }),
  z.object({ type: z.literal('running'), seq: z.number().int(), stage: z.enum(['context', 'generate']) }),
  z.object({ type: z.literal('progress'), seq: z.number().int(), percent: z.number().min(0).max(100) }),
  z.object({ type: z.literal('candidate'), seq: z.number().int(), candidate: candidateSchema }),
  z.object({ type: z.literal('succeeded'), seq: z.number().int(), candidates_count: z.number().int(), latency_ms: z.number().int() }),
  z.object({ type: z.literal('failed'), seq: z.number().int(), code: z.string(), message: z.string(), retryable: z.boolean() }),
  z.object({ type: z.literal('cancelled'), seq: z.number().int(), reason: z.enum(['user', 'superseded']) }),
]);

export const acceptCandidateRequestSchema = z.object({
  base_version: z.number().int().nonnegative(),
  idempotency_key: z.string().uuid().optional(),
});

export const acceptCandidateResponseSchema = z.object({
  revision_set_id: z.string().uuid(),
  chapter_version: z.number().int().nonnegative(),
});

export type SelectionRewriteMode = z.infer<typeof selectionRewriteModeSchema>;
export type SelectionRewriteEvent = z.infer<typeof selectionRewriteEventSchema>;
export type Candidate = z.infer<typeof candidateSchema>;
