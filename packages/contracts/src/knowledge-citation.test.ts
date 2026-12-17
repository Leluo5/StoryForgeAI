import { describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_CITATION_EXCERPT_MAX,
  knowledgeCitationCreateRequestSchema,
  knowledgeCitationCreateResponseSchema,
  knowledgeCitationDetachResponseSchema,
  knowledgeCitationRebindRequestSchema,
  knowledgeDeleteResponseSchema,
  knowledgeRefSchema,
  knowledgeRefsQuerySchema,
  knowledgeTextCitationSchema
} from './knowledge';

const id = () => crypto.randomUUID();

const ref = {
  id: id(),
  entry_id: id(),
  title: '林远人物设定',
  entry_type: 'character' as const,
  tags: [],
  excerpt: '',
  status: 'active' as const,
  favorite: false,
  pinned: false,
  created_at: '2026-12-02T10:00:00.000Z'
};

const citation = {
  id: id(),
  work_id: id(),
  entry_id: id(),
  entry_title: '林远人物设定',
  entry_type: 'character',
  chapter_id: id(),
  paragraph_pid: id(),
  range_start: 12,
  range_end: 24,
  excerpt: '雪落满肩',
  citation_type: 'reference' as const,
  status: 'active' as const,
  created_at: '2026-12-02T10:00:00.000Z',
  updated_at: '2026-12-02T10:00:00.000Z'
};

describe('M-Ed-6 T01 知识引用契约', () => {
  it('作品库引用 origin 默认 manual，显式 citation 可解析', () => {
    expect(knowledgeRefSchema.parse(ref).origin).toBe('manual');
    expect(knowledgeRefSchema.parse({ ...ref, origin: 'citation' }).origin).toBe('citation');
    expect(knowledgeRefSchema.safeParse({ ...ref, origin: 'auto' }).success).toBe(false);
  });

  it('引用列表 origin 过滤：可选，不传表示全部', () => {
    expect(knowledgeRefsQuerySchema.parse({})).toEqual({});
    expect(knowledgeRefsQuerySchema.parse({ origin: 'citation' }).origin).toBe('citation');
    expect(knowledgeRefsQuerySchema.safeParse({ origin: 'manual ' }).success).toBe(false);
  });

  it('创建引用：citation_type 默认 reference，range 顺序校验，excerpt ≤120', () => {
    const parsed = knowledgeCitationCreateRequestSchema.parse({
      entry_id: id(),
      paragraph_pid: id(),
      range_start: 12,
      range_end: 24,
      excerpt: '雪落满肩'
    });
    expect(parsed.citation_type).toBe('reference');
    expect(
      knowledgeCitationCreateRequestSchema.safeParse({
        entry_id: id(),
        paragraph_pid: id(),
        range_start: 24,
        range_end: 12
      }).success
    ).toBe(false);
    expect(KNOWLEDGE_CITATION_EXCERPT_MAX).toBe(120);
    expect(
      knowledgeCitationCreateRequestSchema.safeParse({
        entry_id: id(),
        paragraph_pid: id(),
        excerpt: '字'.repeat(KNOWLEDGE_CITATION_EXCERPT_MAX + 1)
      }).success
    ).toBe(false);
    // 整段引用（范围为 null/缺省）合法
    expect(
      knowledgeCitationCreateRequestSchema.safeParse({
        entry_id: id(),
        paragraph_pid: id(),
        range_start: null,
        range_end: null
      }).success
    ).toBe(true);
  });

  it('创建响应：created 区分 201 新建与 200 幂等更新', () => {
    expect(knowledgeCitationCreateResponseSchema.parse({ citation, created: true }).created).toBe(true);
    expect(knowledgeCitationCreateResponseSchema.parse({ citation, created: false }).created).toBe(false);
  });

  it('重挂与解除：复用同一读模型，解除返回 citation', () => {
    expect(
      knowledgeCitationRebindRequestSchema.parse({ paragraph_pid: id(), range_start: 0, range_end: 4 })
        .paragraph_pid
    ).toBeTruthy();
    expect(
      knowledgeCitationRebindRequestSchema.safeParse({ paragraph_pid: id(), range_start: 4, range_end: 0 })
        .success
    ).toBe(false);
    expect(knowledgeCitationDetachResponseSchema.parse({ citation }).citation.id).toBe(citation.id);
  });

  it('引用状态派生枚举：active / source_deleted / invalid / detached', () => {
    for (const status of ['active', 'source_deleted', 'invalid', 'detached'] as const) {
      expect(knowledgeTextCitationSchema.parse({ ...citation, status }).status).toBe(status);
    }
    expect(knowledgeTextCitationSchema.safeParse({ ...citation, status: 'deleted' }).success).toBe(false);
    // entry_id 为空（条目彻底删）仍可解析，标题/类型快照保留
    expect(knowledgeTextCitationSchema.parse({ ...citation, entry_id: null, status: 'invalid' }).entry_id).toBeNull();
  });

  it('删除响应 citation_count 顶层可选，缺省 0，不依赖 referenced_by', () => {
    const withCount = knowledgeDeleteResponseSchema.parse({
      referenced_by: [{ work_id: id(), work_title: '长夜行', ref_count: 2 }],
      citation_count: 3
    });
    expect(withCount.citation_count).toBe(3);
    expect(knowledgeDeleteResponseSchema.parse({ referenced_by: [] }).citation_count).toBe(0);
  });
});
