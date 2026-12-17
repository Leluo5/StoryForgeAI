import { describe, expect, it } from 'vitest';
import {
  chapterDraftOriginSchema,
  draftOriginListResponseSchema,
  draftOriginQuerySchema,
  draftSourceTypeSchema
} from './draft-origin';

const uuid = () => crypto.randomUUID();

function origin(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    work_id: uuid(),
    chapter_id: uuid(),
    paragraph_pid: 'p-1',
    source_type: 'ai_task',
    source_id: uuid(),
    from_version: 3,
    to_version: 4,
    summary: '接受 AI 修订',
    created_at: '2026-12-17T08:00:00.000Z',
    superseded_at: null,
    ...overrides
  };
}

describe('draft-origin contracts', () => {
  it('五种来源均可解析', () => {
    for (const source of ['manual', 'ai_task', 'revision_set', 'import', 'rewrite'] as const) {
      expect(draftSourceTypeSchema.parse(source)).toBe(source);
    }
    expect(draftSourceTypeSchema.safeParse('ai').success).toBe(false);
  });

  it('合法来源记录通过；source_id 与 superseded_at 可为空', () => {
    expect(chapterDraftOriginSchema.parse(origin())).toBeTruthy();
    expect(chapterDraftOriginSchema.parse(origin({ source_type: 'manual', source_id: null, superseded_at: null }))).toBeTruthy();
  });

  it('版本号为非负整数；summary ≤200', () => {
    expect(chapterDraftOriginSchema.safeParse(origin({ from_version: -1 })).success).toBe(false);
    expect(chapterDraftOriginSchema.safeParse(origin({ summary: 'x'.repeat(201) })).success).toBe(false);
  });

  it('pid 查询可选，空串拒绝', () => {
    expect(draftOriginQuerySchema.parse({})).toEqual({});
    expect(draftOriginQuerySchema.parse({ pid: 'p-1' }).pid).toBe('p-1');
    expect(draftOriginQuerySchema.safeParse({ pid: '' }).success).toBe(false);
  });

  it('列表响应带 chapter_id 与来源数组', () => {
    const chapterId = uuid();
    expect(
      draftOriginListResponseSchema.parse({ chapter_id: chapterId, origins: [origin({ chapter_id: chapterId })] }).origins
    ).toHaveLength(1);
  });
});
