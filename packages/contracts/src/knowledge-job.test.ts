import { describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_AGENT_JOB_BATCH_LIMITS,
  knowledgeAgentJobCreateRequestSchema,
  knowledgeAgentJobCreateResponseSchema,
  knowledgeAgentJobKindSchema,
  knowledgeExportRequestSchema,
  knowledgeImportCommitRequestSchema,
  knowledgeImportPreviewResponseSchema,
  knowledgeJobEventSchema,
  knowledgeJobEventTypeSchema,
  knowledgeJobKindSchema,
  knowledgeJobProgressSchema,
  knowledgeJobReplayQuerySchema,
  knowledgeJobSchema,
  knowledgeJobStatusSchema,
  knowledgeUploadResponseSchema
} from './knowledge-job';

const uuid = () => crypto.randomUUID();
const now = new Date().toISOString();

describe('knowledge job enums', () => {
  it('has thirteen kinds (M3c-3 eight + §5.7.2 kb.* five)', () => {
    expect(knowledgeJobKindSchema.options).toEqual([
      'ingest',
      'structure',
      'outline',
      'export_markdown',
      'export_backup',
      'import_markdown',
      'restore_backup',
      'tag_suggest',
      'kb.type_detect',
      'kb.structure',
      'kb.auto_tag',
      'kb.link_suggest',
      'kb.consistency_check'
    ]);
  });

  it('has five statuses', () => {
    expect(knowledgeJobStatusSchema.options).toEqual(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
  });

  it('has six SSE event types', () => {
    expect(knowledgeJobEventTypeSchema.options).toEqual(['queued', 'running', 'progress', 'succeeded', 'failed', 'cancelled']);
  });
});

describe('knowledge job progress', () => {
  it('accepts valid progress and rejects out-of-range percent', () => {
    expect(knowledgeJobProgressSchema.safeParse({ stage: '结构化', processed: 1, total: 10, percent: 10 }).success).toBe(true);
    expect(knowledgeJobProgressSchema.safeParse({ stage: '结构化', processed: 1, total: 10, percent: 101 }).success).toBe(false);
    expect(knowledgeJobProgressSchema.safeParse({ stage: '结构化', processed: 1, total: 10, percent: -1 }).success).toBe(false);
  });

  it('rejects unknown progress fields', () => {
    expect(
      knowledgeJobProgressSchema.safeParse({ stage: 's', processed: 0, total: 0, percent: 0, extra: 1 }).success
    ).toBe(false);
  });
});

describe('knowledge job entity', () => {
  function job(overrides: Record<string, unknown> = {}) {
    return {
      id: uuid(),
      kind: 'ingest',
      status: 'queued',
      library_scope: 'global',
      progress: { stage: '等待', processed: 0, total: 0, percent: 0 },
      result: {},
      error: null,
      created_at: now,
      finished_at: null,
      ...overrides
    };
  }

  it('accepts a full job', () => {
    expect(knowledgeJobSchema.safeParse(job()).success).toBe(true);
    expect(knowledgeJobSchema.safeParse(job({ error: { code: 'X', message: 'm' } })).success).toBe(true);
  });

  it('rejects unknown fields and bad error code', () => {
    expect(knowledgeJobSchema.safeParse(job({ extra: 1 })).success).toBe(false);
    expect(knowledgeJobSchema.safeParse(job({ error: { message: 'm' } })).success).toBe(false);
  });

  it('accepts §5.7.3 agent_id on the job view', () => {
    expect(knowledgeJobSchema.safeParse(job({ kind: 'kb.auto_tag', agent_id: uuid() })).success).toBe(true);
    expect(knowledgeJobSchema.safeParse(job({ agent_id: null })).success).toBe(true);
    expect(knowledgeJobSchema.safeParse(job({ agent_id: 'not-a-uuid' })).success).toBe(false);
  });
});

describe('knowledge SSE event', () => {
  it('accepts events with optional progress/payload', () => {
    expect(knowledgeJobEventSchema.safeParse({ seq: 1, type: 'queued', job_id: uuid(), at: now }).success).toBe(true);
    expect(
      knowledgeJobEventSchema.safeParse({ seq: 2, type: 'progress', job_id: uuid(), progress: { stage: 's', processed: 1, total: 2, percent: 50 }, at: now }).success
    ).toBe(true);
    expect(knowledgeJobEventSchema.safeParse({ seq: 3, type: 'failed', job_id: uuid(), payload: { code: 'X' }, at: now }).success).toBe(true);
  });

  it('rejects unknown event type and seq negative', () => {
    expect(knowledgeJobEventSchema.safeParse({ seq: 1, type: 'bogus', job_id: uuid(), at: now }).success).toBe(false);
    expect(knowledgeJobEventSchema.safeParse({ seq: -1, type: 'queued', job_id: uuid(), at: now }).success).toBe(false);
  });
});

describe('knowledge replay query', () => {
  it('accepts after_seq and rejects unknown fields', () => {
    expect(knowledgeJobReplayQuerySchema.safeParse({}).success).toBe(true);
    expect(knowledgeJobReplayQuerySchema.safeParse({ after_seq: 5 }).success).toBe(true);
    expect(knowledgeJobReplayQuerySchema.safeParse({ after_seq: '5' }).success).toBe(true);
    expect(knowledgeJobReplayQuerySchema.safeParse({ after_seq: -1 }).success).toBe(false);
    expect(knowledgeJobReplayQuerySchema.safeParse({ unknown: 'x' }).success).toBe(false);
  });
});

describe('knowledge upload response', () => {
  it('accepts jobs and rejected arrays', () => {
    expect(
      knowledgeUploadResponseSchema.safeParse({
        jobs: [{ job_id: uuid(), file_name: 'a.pdf', status: 'queued' }],
        rejected: []
      }).success
    ).toBe(true);
    expect(
      knowledgeUploadResponseSchema.safeParse({
        jobs: [],
        rejected: [{ file_name: 'b.exe', code: 'KNOWLEDGE_FILE_TYPE_UNSUPPORTED', message: 'm' }]
      }).success
    ).toBe(true);
  });

  it('rejects unknown fields', () => {
    expect(knowledgeUploadResponseSchema.safeParse({ jobs: [], rejected: [], extra: 1 }).success).toBe(false);
  });
});

describe('knowledge export request', () => {
  it('requires markdown format', () => {
    expect(knowledgeExportRequestSchema.safeParse({ scope: 'global', format: 'markdown' }).success).toBe(true);
    expect(knowledgeExportRequestSchema.safeParse({ scope: 'global', format: 'zip' }).success).toBe(false);
  });

  it('caps entry_ids at 200', () => {
    expect(
      knowledgeExportRequestSchema.safeParse({ scope: 'global', format: 'markdown', entry_ids: Array.from({ length: 201 }, () => uuid()) }).success
    ).toBe(false);
    expect(
      knowledgeExportRequestSchema.safeParse({ scope: 'global', format: 'markdown', entry_ids: Array.from({ length: 200 }, () => uuid()) }).success
    ).toBe(true);
  });
});

describe('knowledge agent job (contract §5.7.2)', () => {
  it('freezes five kb kinds with per-kind batch limits', () => {
    expect(knowledgeAgentJobKindSchema.options).toEqual([
      'kb.type_detect',
      'kb.structure',
      'kb.auto_tag',
      'kb.link_suggest',
      'kb.consistency_check'
    ]);
    expect(KNOWLEDGE_AGENT_JOB_BATCH_LIMITS).toEqual({
      'kb.type_detect': 50,
      'kb.structure': 20,
      'kb.auto_tag': 50,
      'kb.link_suggest': 20,
      'kb.consistency_check': 10
    });
  });

  it('requires exactly one of entry_id / entry_ids', () => {
    expect(knowledgeAgentJobCreateRequestSchema.safeParse({ kind: 'kb.type_detect', entry_id: uuid() }).success).toBe(true);
    expect(knowledgeAgentJobCreateRequestSchema.safeParse({ kind: 'kb.auto_tag', entry_ids: [uuid()] }).success).toBe(true);
    expect(knowledgeAgentJobCreateRequestSchema.safeParse({ kind: 'kb.type_detect' }).success).toBe(false);
    expect(
      knowledgeAgentJobCreateRequestSchema.safeParse({ kind: 'kb.type_detect', entry_id: uuid(), entry_ids: [uuid()] }).success
    ).toBe(false);
    expect(knowledgeAgentJobCreateRequestSchema.safeParse({ kind: 'kb.type_detect', entry_ids: [] }).success).toBe(false);
  });

  it('accepts optional work_id / agent_id / payload and rejects unknown fields', () => {
    const base = { kind: 'kb.structure', entry_ids: [uuid()] };
    expect(
      knowledgeAgentJobCreateRequestSchema.safeParse({
        ...base,
        work_id: uuid(),
        agent_id: uuid(),
        payload: { force_type: 'setting', text_window: '近文' }
      }).success
    ).toBe(true);
    expect(knowledgeAgentJobCreateRequestSchema.safeParse({ ...base, unknown: 1 }).success).toBe(false);
    expect(knowledgeAgentJobCreateRequestSchema.safeParse({ kind: 'kb.unknown', entry_id: uuid() }).success).toBe(false);
  });

  it('validates the create response shape (job_id/status/agent_id/progress)', () => {
    const okBody = { job_id: uuid(), status: 'queued', agent_id: uuid(), progress: { done: 0, total: 3 } };
    expect(knowledgeAgentJobCreateResponseSchema.safeParse(okBody).success).toBe(true);
    expect(knowledgeAgentJobCreateResponseSchema.safeParse({ ...okBody, status: 'succeeded' }).success).toBe(false);
    expect(knowledgeAgentJobCreateResponseSchema.safeParse({ ...okBody, progress: { done: 1 } }).success).toBe(false);
    expect(knowledgeAgentJobCreateResponseSchema.safeParse({ ...okBody, extra: 1 }).success).toBe(false);
  });
});

describe('knowledge import preview/commit', () => {
  it('accepts preview response and rejects unknown fields', () => {
    const preview = {
      preview_id: uuid(),
      files: [{ file_name: 'a.md', title: 't', entry_type: 'article', excerpt: 'e', size: 10, conflict: 'new' }],
      conflicts: [],
      summary: { total: 1, duplicate: 0, name_collision: 0, new: 1, failed: 0 }
    };
    expect(knowledgeImportPreviewResponseSchema.safeParse(preview).success).toBe(true);
    expect(knowledgeImportPreviewResponseSchema.safeParse({ ...preview, extra: 1 }).success).toBe(false);
  });

  it('accepts commit with policy and resolutions', () => {
    expect(knowledgeImportCommitRequestSchema.safeParse({ preview_id: uuid(), policy: 'overwrite' }).success).toBe(true);
    expect(
      knowledgeImportCommitRequestSchema.safeParse({ preview_id: uuid(), policy: 'rename', resolutions: [{ file_index: 0, action: 'skip' }] }).success
    ).toBe(true);
    expect(knowledgeImportCommitRequestSchema.safeParse({ preview_id: uuid(), policy: 'bogus' }).success).toBe(false);
  });
});
