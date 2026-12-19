import { describe, expect, it } from 'vitest';
import {
  selectionRewriteModeSchema,
  selectionRewriteRequestSchema,
  selectionRewriteEventSchema,
  candidateSchema,
  acceptCandidateRequestSchema,
  acceptCandidateResponseSchema
} from './editor-ai';

const uuid = () => crypto.randomUUID();

const baseReq = {
  chapter_id: uuid(),
  work_id: uuid(),
  mode: 'polish',
  from: 0,
  to: 10,
  selection_text: '一段被选中的文字',
  base_version: 3,
  client_request_id: uuid()
};

describe('editor-ai contracts', () => {
  it('enforces rewrite mode enum', () => {
    expect(selectionRewriteModeSchema.safeParse('polish').success).toBe(true);
    expect(selectionRewriteModeSchema.safeParse('rewrite').success).toBe(true);
    expect(selectionRewriteModeSchema.safeParse('translate').success).toBe(false);
  });

  it('validates rewrite request with defaults and optional tone/ratio/windows', () => {
    const parsed = selectionRewriteRequestSchema.parse(baseReq);
    expect(parsed.candidates).toBe(1); // 默认 1
    expect(selectionRewriteRequestSchema.safeParse({ ...baseReq, mode: 'bogus' }).success).toBe(false);
    // W28 P1：候选上限放宽到注册表 max=5，越界仍拒绝
    expect(selectionRewriteRequestSchema.safeParse({ ...baseReq, candidates: 5 }).success).toBe(true);
    expect(selectionRewriteRequestSchema.safeParse({ ...baseReq, candidates: 6 }).success).toBe(false);
    expect(selectionRewriteRequestSchema.safeParse({ ...baseReq, ratio: 0.2 }).success).toBe(false);
    // W28 P1：选区原文上限放宽到注册表 max=20000（逐作者生效值由服务端收敛），越界仍拒绝
    expect(selectionRewriteRequestSchema.safeParse({ ...baseReq, selection_text: 'x'.repeat(20000) }).success).toBe(true);
    expect(selectionRewriteRequestSchema.safeParse({ ...baseReq, selection_text: 'x'.repeat(20001) }).success).toBe(false);
  });

  it('discriminates events by type and rejects unknown type', () => {
    const queued = { type: 'queued', seq: 1, task_id: uuid() };
    const candidate = {
      type: 'candidate',
      seq: 2,
      candidate: { candidate_id: uuid(), index: 0, kind: 'replace', text: '改写', from: 0, to: 10, finish_reason: 'stop' }
    };
    expect(selectionRewriteEventSchema.safeParse(queued).success).toBe(true);
    expect(selectionRewriteEventSchema.safeParse(candidate).success).toBe(true);
    expect(selectionRewriteEventSchema.safeParse({ ...queued, type: 'bogus' }).success).toBe(false);
    expect(selectionRewriteEventSchema.safeParse({ ...candidate, candidate: { ...candidate.candidate, index: 3 } }).success).toBe(false);
  });

  it('validates candidate index cap and kind', () => {
    const good = { candidate_id: uuid(), index: 2, kind: 'insert', text: 't', from: 0, to: 1, finish_reason: 'stop' };
    expect(candidateSchema.safeParse(good).success).toBe(true);
    expect(candidateSchema.safeParse({ ...good, index: 3 }).success).toBe(false);
    expect(candidateSchema.safeParse({ ...good, kind: 'merge' }).success).toBe(false);
  });

  it('validates accept-candidate request with optional idempotency key', () => {
    expect(acceptCandidateRequestSchema.safeParse({ base_version: 3 }).success).toBe(true);
    expect(acceptCandidateRequestSchema.safeParse({ base_version: 3, idempotency_key: uuid() }).success).toBe(true);
    expect(acceptCandidateRequestSchema.safeParse({ base_version: -1 }).success).toBe(false);
  });

  it('parses accept-candidate response shape', () => {
    expect(acceptCandidateResponseSchema.safeParse({ revision_set_id: uuid(), chapter_version: 5 }).success).toBe(true);
    expect(acceptCandidateResponseSchema.safeParse({ revision_set_id: uuid() }).success).toBe(false);
  });
});
