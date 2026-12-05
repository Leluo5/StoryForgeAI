// M3c-5 T04 双域标签端点 · 接口层单测
// 验证：新端点编排（createDomainTag / updateDomainTag / mergeTags 透传）+ 旧端点回归 +
//       POST/PATCH/merge 请求体可选字段与 Zod 校验。
// 守卫（SessionGuard/CsrfGuard）与路由前缀不在本单测覆盖（由 e2e 验证）。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ServiceUnavailableException,
  UnprocessableEntityException
} from '@nestjs/common';
import { KnowledgeTagsController } from './tags.controller';
import { KnowledgeTagsService } from './tags.service';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
  createTagBodySchema,
  knowledgeTagListQuerySchema,
  knowledgeTagSearchQuerySchema,
  mergeTagBodySchema,
  updateTagBodySchema
} from '@storyforge/contracts';
import { env } from '../config/env';
import type { KnowledgeTagSearchQuery } from '@storyforge/contracts';
import type { AuthenticatedRequest } from '../common/http';

const AUTHOR_ID = randomUUID();

/** 已认证请求（绕 guard 直调方法，author 固定） */
function req(overrides: Partial<AuthenticatedRequest> = {}): AuthenticatedRequest {
  return {
    requestId: 'req-t04-tags',
    cookies: {},
    get: () => undefined,
    author: { id: AUTHOR_ID, email: 'x@example.com', display_name: 'X', created_at: '', updated_at: '' },
    ...overrides
  } as unknown as AuthenticatedRequest;
}

function domainView(overrides: Record<string, unknown> = {}) {
  return {
    id: randomUUID(),
    name: '标签A',
    slug: 'tag-a',
    scope: 'author',
    work_id: null,
    category: 'custom',
    description: null,
    is_system: false,
    is_pinned: false,
    status: 'active',
    merged_into_id: null,
    usage_count: 0,
    ...overrides
  };
}

describe('KnowledgeTagsController · T04 双域标签端点编排', () => {
  let controller: KnowledgeTagsController;
  const tags = {
    listTags: vi.fn(),
    createTag: vi.fn(),
    renameTag: vi.fn(),
    deleteTag: vi.fn(),
    createDomainTag: vi.fn(),
    updateDomainTag: vi.fn(),
    mergeTags: vi.fn(),
    searchTags: vi.fn()
  };

  beforeEach(() => {
    vi.clearAllMocks();
    tags.listTags.mockResolvedValue([{ id: randomUUID(), name: '标签A', entry_count: 2 }]);
    tags.createTag.mockResolvedValue({ id: randomUUID(), name: '标签A', entry_count: 0 });
    tags.renameTag.mockResolvedValue({ id: randomUUID(), name: '标签B', entry_count: 3 });
    tags.deleteTag.mockResolvedValue({ ok: true });
    tags.createDomainTag.mockResolvedValue(domainView());
    tags.updateDomainTag.mockResolvedValue(domainView({ name: '标签B' }));
    tags.mergeTags.mockResolvedValue({
      from_id: randomUUID(),
      to_id: randomUUID(),
      moved_links: 2,
      dropped_links: 1
    });
    tags.searchTags.mockResolvedValue({
      items: [domainView()],
      total: 1,
      page: 1,
      page_size: 20
    });
    controller = new KnowledgeTagsController(tags as unknown as KnowledgeTagsService);
  });

  // ── GET /knowledge/tags（旧端点回归） ──

  it('listTags：旧端点透传 scope 与 work_id，响应含 entry_count', async () => {
    const wid = randomUUID();
    const res = await controller.listTags(req(), { scope: 'work', work_id: wid });
    expect(tags.listTags).toHaveBeenCalledWith(AUTHOR_ID, 'work', wid);
    expect(res.request_id).toBe('req-t04-tags');
    expect(res.data[0]).toHaveProperty('entry_count');
  });

  // ── POST /knowledge/tags ──

  it('createTag：仅 scope+name（新字段可选）→ createDomainTag', async () => {
    await controller.createTag(req(), { scope: 'author', name: '新标签' });
    expect(tags.createDomainTag).toHaveBeenCalledWith(AUTHOR_ID, {
      scope: 'author',
      name: '新标签'
    });
  });

  it('createTag：作品域 + work_id 及分类说明透传 createDomainTag', async () => {
    const wid = randomUUID();
    await controller.createTag(req(), {
      scope: 'work',
      work_id: wid,
      name: '角色甲',
      category: 'entity',
      description: '角色专属'
    });
    expect(tags.createDomainTag).toHaveBeenCalledWith(AUTHOR_ID, {
      scope: 'work',
      work_id: wid,
      name: '角色甲',
      category: 'entity',
      description: '角色专属'
    });
  });

  it('createTag：开关关闭时退回旧语义 createTag（global/work）', async () => {
    const saved = env.KNOWLEDGE_TAG_V2;
    env.KNOWLEDGE_TAG_V2 = false;
    try {
      const wid = randomUUID();
      await controller.createTag(req(), { scope: 'author', name: '旧作者标签' });
      expect(tags.createTag).toHaveBeenCalledWith(AUTHOR_ID, {
        scope: 'global',
        name: '旧作者标签'
      });
      await controller.createTag(req(), { scope: 'work', work_id: wid, name: '旧作品标签' });
      expect(tags.createTag).toHaveBeenCalledWith(AUTHOR_ID, {
        scope: 'work',
        work_id: wid,
        name: '旧作品标签'
      });
      expect(tags.createDomainTag).not.toHaveBeenCalled();
    } finally {
      env.KNOWLEDGE_TAG_V2 = saved;
    }
  });

  // ── PATCH /knowledge/tags/:tagId ──

  it('updateTag：仅 name 时透传 patch {name}', async () => {
    const id = randomUUID();
    await controller.updateTag(req(), id, { name: '改名后' });
    expect(tags.updateDomainTag).toHaveBeenCalledWith(AUTHOR_ID, id, { name: '改名后' });
  });

  it('updateTag：pin/描述/分类/状态一并透传', async () => {
    const id = randomUUID();
    await controller.updateTag(req(), id, {
      category: 'craft',
      description: '说明',
      is_pinned: true,
      status: 'disabled'
    });
    expect(tags.updateDomainTag).toHaveBeenCalledWith(AUTHOR_ID, id, {
      category: 'craft',
      description: '说明',
      is_pinned: true,
      status: 'disabled'
    });
  });

  it('updateTag：开关关闭时仅允许重命名，其他字段 → 400', async () => {
    const saved = env.KNOWLEDGE_TAG_V2;
    env.KNOWLEDGE_TAG_V2 = false;
    try {
      const id = randomUUID();
      await controller.updateTag(req(), id, { name: '旧改名' });
      expect(tags.renameTag).toHaveBeenCalledWith(AUTHOR_ID, id, '旧改名');
      await expect(controller.updateTag(req(), id, { is_pinned: true })).rejects.toBeInstanceOf(
        BadRequestException
      );
    } finally {
      env.KNOWLEDGE_TAG_V2 = saved;
    }
  });

  // ── POST /knowledge/tags/merge（02 §4：body {from_id,to_id}） ──

  it('mergeTag：按 body {from_id,to_id} 透传并返回合并计数', async () => {
    const fromId = randomUUID();
    const toId = randomUUID();
    const res = await controller.mergeTag(req(), { from_id: fromId, to_id: toId });
    expect(tags.mergeTags).toHaveBeenCalledWith(AUTHOR_ID, fromId, toId);
    expect(res.data).toMatchObject({ moved_links: 2, dropped_links: 1 });
  });

  it('mergeTag：开关关闭 → 503 未启用', async () => {
    const saved = env.KNOWLEDGE_TAG_V2;
    env.KNOWLEDGE_TAG_V2 = false;
    try {
      await expect(
        controller.mergeTag(req(), { from_id: randomUUID(), to_id: randomUUID() })
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(tags.mergeTags).not.toHaveBeenCalled();
    } finally {
      env.KNOWLEDGE_TAG_V2 = saved;
    }
  });

  // ── GET /knowledge/tags/search（T08 标签管理页：分类分组 + 搜索 + 使用次数 + 状态） ──

  it('searchTags：开关关闭 → 503 未启用且不调用服务层', async () => {
    const saved = env.KNOWLEDGE_TAG_V2;
    env.KNOWLEDGE_TAG_V2 = false;
    try {
      await expect(controller.searchTags(req(), {})).rejects.toBeInstanceOf(
        ServiceUnavailableException
      );
      expect(tags.searchTags).not.toHaveBeenCalled();
    } finally {
      env.KNOWLEDGE_TAG_V2 = saved;
    }
  });

  it('searchTags：开关开启 + 无参 → 透传空对象，响应为分页结构', async () => {
    const res = await controller.searchTags(req(), {});
    expect(tags.searchTags).toHaveBeenCalledWith(AUTHOR_ID, {});
    expect(res.request_id).toBe('req-t04-tags');
    expect(res.data).toMatchObject({ items: [expect.anything()], total: 1, page: 1, page_size: 20 });
  });

  it('searchTags：q/scope/work_id/category/status/page/page_size 全量透传（字符串 coerce 为整数）', async () => {
    const wid = randomUUID();
    // 直调方法：先经 pipe 模拟 query 字符串 coerce，再调 handler
    const pipe = new ZodValidationPipe(knowledgeTagSearchQuerySchema);
    const res = await controller.searchTags(req(), pipe.transform({
      q: '角色',
      scope: 'work',
      work_id: wid,
      category: 'entity',
      status: 'disabled',
      page: '2',
      page_size: '50'
    }));
    expect(tags.searchTags).toHaveBeenCalledWith(AUTHOR_ID, {
      q: '角色',
      scope: 'work',
      work_id: wid,
      category: 'entity',
      status: 'disabled',
      page: 2,
      page_size: 50
    });
    expect(res.data).toEqual({ items: [expect.anything()], total: 1, page: 1, page_size: 20 });
  });

  it('searchTags：status=all 原样透传（服务层用 all 表示不过滤状态）', async () => {
    await controller.searchTags(req(), { status: 'all' });
    expect(tags.searchTags).toHaveBeenCalledWith(AUTHOR_ID, { status: 'all' });
  });

  it('searchTags：非法查询在校验阶段即被拒（422），服务层不被调用', async () => {
    const pipe = new ZodValidationPipe(knowledgeTagSearchQuerySchema);
    const illegal = [{ page_size: '9999' }, { bogus: 1 }, { status: 'weird' }] as unknown[];
    for (const query of illegal) {
      await expect(
        (async () => {
          pipe.transform(query);
          await controller.searchTags(req(), query as KnowledgeTagSearchQuery);
        })()
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    }
    expect(tags.searchTags).not.toHaveBeenCalled();
  });

  // ── DELETE /knowledge/tags/:tagId（旧端点回归） ──

  it('deleteTag：旧端点透传 tagId，返回 ok', async () => {
    const id = randomUUID();
    const res = await controller.deleteTag(req(), id);
    expect(tags.deleteTag).toHaveBeenCalledWith(AUTHOR_ID, id);
    expect(res.data).toEqual({ ok: true });
  });
});

describe('KnowledgeTagsController · T04 请求体 Zod 校验', () => {
  it('list query：缺 scope / 非法 work_id → 422', () => {
    const pipe = new ZodValidationPipe(knowledgeTagListQuerySchema);
    expect(() => pipe.transform({})).toThrow();
    expect(() => pipe.transform({ scope: 'work', work_id: 'not-a-uuid' })).toThrow();
  });

  it('create：仅 name 通过，scope 默认 author', () => {
    const pipe = new ZodValidationPipe(createTagBodySchema);
    const parsed = pipe.transform({ name: '新标签' });
    expect(parsed).toMatchObject({ scope: 'author', name: '新标签' });
  });

  it('create：旧值 scope=global 归一为 author', () => {
    const pipe = new ZodValidationPipe(createTagBodySchema);
    const parsed = pipe.transform({ scope: 'global', name: '旧标签' });
    expect((parsed as { scope: string }).scope).toBe('author');
  });

  it('create：作品域带合法 work_id 通过；未知字段拒绝', () => {
    const pipe = new ZodValidationPipe(createTagBodySchema);
    expect(() =>
      pipe.transform({ scope: 'work', work_id: randomUUID(), name: '作品标签' })
    ).not.toThrow();
    expect(() => pipe.transform({ scope: 'author', name: 'x', bogus: 1 })).toThrow();
  });

  it('update：空对象与未知字段拒绝，合法字段通过', () => {
    const pipe = new ZodValidationPipe(updateTagBodySchema);
    expect(() => pipe.transform({})).toThrow();
    expect(() => pipe.transform({ bogus: 1 })).toThrow();
    expect(() => pipe.transform({ name: '改名' })).not.toThrow();
    expect(() => pipe.transform({ status: 'merged' })).toThrow(); // 只允许 active/disabled
  });

  it('merge：from_id / to_id 均必填且为 uuid', () => {
    const pipe = new ZodValidationPipe(mergeTagBodySchema);
    expect(() => pipe.transform({})).toThrow();
    expect(() => pipe.transform({ to_id: randomUUID() })).toThrow();
    expect(() => pipe.transform({ from_id: randomUUID() })).toThrow();
    expect(() => pipe.transform({ from_id: 'not-a-uuid', to_id: randomUUID() })).toThrow();
    expect(() => pipe.transform({ from_id: randomUUID(), to_id: randomUUID() })).not.toThrow();
  });

  it('search query：page / page_size 为字符串时 coerce 为整数', () => {
    const pipe = new ZodValidationPipe(knowledgeTagSearchQuerySchema);
    expect(pipe.transform({ page: '2', page_size: '50' })).toEqual({ page: 2, page_size: 50 });
  });

  it('search query：page_size 超上限 / 未知字段 / 非法状态 → 422', () => {
    const pipe = new ZodValidationPipe(knowledgeTagSearchQuerySchema);
    expect(() => pipe.transform({ page_size: '9999' })).toThrow(UnprocessableEntityException);
    expect(() => pipe.transform({ q: 'x', bogus: 1 })).toThrow(UnprocessableEntityException);
    expect(() => pipe.transform({ status: 'weird' })).toThrow(UnprocessableEntityException);
    expect(() => pipe.transform({ q: ' 角色 ', scope: 'work', page: '1' })).not.toThrow();
  });
});
