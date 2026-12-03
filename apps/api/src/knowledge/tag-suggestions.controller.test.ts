// M3c-5 T05 标签建议端点单测（开关与参数编排）
// 覆盖：KNOWLEDGE_TAG_V2 关闭 → 503；批量入队透传；建议列表默认 pending；Zod 校验。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';
import {
  knowledgeTagSuggestBatchRequestSchema,
  knowledgeTagSuggestionListQuerySchema
} from '@storyforge/contracts';
import { KnowledgeTagSuggestionsController } from './tag-suggestions.controller';
import type { KnowledgeTagSuggestionService } from './tag-suggestion.service';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { env } from '../config/env';
import type { AuthenticatedRequest } from '../common/http';

const AUTHOR_ID = randomUUID();

function req(): AuthenticatedRequest {
  return {
    requestId: 'req-t05-suggest',
    cookies: {},
    get: () => undefined,
    author: { id: AUTHOR_ID, email: 'x@example.com', display_name: 'X', created_at: '', updated_at: '' }
  } as unknown as AuthenticatedRequest;
}

describe('KnowledgeTagSuggestionsController · T05 骨架端点', () => {
  let controller: KnowledgeTagSuggestionsController;
  const suggestions = {
    enqueueBatchSuggest: vi.fn(),
    listSuggestions: vi.fn()
  };

  beforeEach(() => {
    vi.clearAllMocks();
    suggestions.enqueueBatchSuggest.mockResolvedValue({ id: randomUUID(), status: 'queued' });
    suggestions.listSuggestions.mockResolvedValue([]);
    controller = new KnowledgeTagSuggestionsController(
      suggestions as unknown as KnowledgeTagSuggestionService
    );
  });

  it('批量入队：透传 entry_ids，返回 { job_id, status }', async () => {
    const ids = [randomUUID(), randomUUID()];
    const res = await controller.batchSuggest(req(), { entry_ids: ids });
    expect(suggestions.enqueueBatchSuggest).toHaveBeenCalledWith(AUTHOR_ID, ids);
    expect(res.data).toMatchObject({ status: 'queued' });
    expect(res.data.job_id).toBeTruthy();
  });

  it('建议列表：status 缺省 pending', async () => {
    const entryId = randomUUID();
    await controller.listSuggestions(req(), entryId, {});
    expect(suggestions.listSuggestions).toHaveBeenCalledWith(AUTHOR_ID, entryId, 'pending');
  });

  it('建议列表：显式 status 透传', async () => {
    const entryId = randomUUID();
    await controller.listSuggestions(req(), entryId, { status: 'ignored' });
    expect(suggestions.listSuggestions).toHaveBeenCalledWith(AUTHOR_ID, entryId, 'ignored');
  });

  it('开关关闭：两个新端点均 503，且不调用服务', async () => {
    const saved = env.KNOWLEDGE_TAG_V2;
    env.KNOWLEDGE_TAG_V2 = false;
    try {
      await expect(
        controller.batchSuggest(req(), { entry_ids: [randomUUID()] })
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      await expect(
        controller.listSuggestions(req(), randomUUID(), {})
      ).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(suggestions.enqueueBatchSuggest).not.toHaveBeenCalled();
      expect(suggestions.listSuggestions).not.toHaveBeenCalled();
    } finally {
      env.KNOWLEDGE_TAG_V2 = saved;
    }
  });
});

describe('KnowledgeTagSuggestionsController · Zod 校验', () => {
  it('批量入队：空数组 / 超过 200 / 非 uuid → 422', () => {
    const pipe = new ZodValidationPipe(knowledgeTagSuggestBatchRequestSchema);
    expect(() => pipe.transform({ entry_ids: [] })).toThrow();
    expect(() =>
      pipe.transform({ entry_ids: Array.from({ length: 201 }, () => randomUUID()) })
    ).toThrow();
    expect(() => pipe.transform({ entry_ids: ['not-a-uuid'] })).toThrow();
    expect(() => pipe.transform({ entry_ids: [randomUUID()], extra: 1 })).toThrow();
    expect(() => pipe.transform({ entry_ids: [randomUUID()] })).not.toThrow();
  });

  it('建议列表查询：仅接受 pending/accepted/ignored', () => {
    const pipe = new ZodValidationPipe(knowledgeTagSuggestionListQuerySchema);
    expect(() => pipe.transform({})).not.toThrow();
    expect(() => pipe.transform({ status: 'pending' })).not.toThrow();
    expect(() => pipe.transform({ status: 'merged' })).toThrow();
  });
});
