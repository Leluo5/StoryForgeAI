import { z } from 'zod';
import {
  createReaderFeedbackLinkRequestSchema,
  readerFeedbackLinkSchema,
  readerFeedbackListQuerySchema,
  readerFeedbackListResponseSchema,
  readerFeedbackSummaryQuerySchema,
  readerFeedbackSummarySchema,
  updateReaderFeedbackLinkRequestSchema,
  type ReaderFeedbackLink,
  type ReaderFeedbackListQuery,
  type ReaderFeedbackSummary,
  type ReaderFeedbackSummaryQuery
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';
import { knowledgeClient } from '../knowledge/knowledge-client';

// M3c-6 T23 读者反馈前端 API 封装（读者反馈闭环设计 §5.2）：
// 列表 / 新建 / 修改 / 删除 / 汇总，复用 apiRequest（CSRF、错误包络、Zod 输出校验）。
// 只写 reader_feedback_links，不调 writer/saveChange（只读不改稿）。

const part = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

const linkResultSchema = z.object({ link: readerFeedbackLinkSchema });
const deleteResultSchema = z.object({ deleted: z.boolean() });

function root(workId: string): string {
  return `/api/v1/works/${part(workId)}/reader-signals`;
}

function searchParams(query: ReaderFeedbackListQuery | ReaderFeedbackSummaryQuery): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const search = params.toString();
  return search ? `?${search}` : '';
}

export interface ReaderFeedbackClient {
  list(workId: string, query?: ReaderFeedbackListQuery): Promise<{ links: ReaderFeedbackLink[] }>;
  create(
    workId: string,
    input: z.input<typeof createReaderFeedbackLinkRequestSchema>
  ): Promise<{ link: ReaderFeedbackLink }>;
  update(
    workId: string,
    linkId: string,
    patch: z.input<typeof updateReaderFeedbackLinkRequestSchema>
  ): Promise<{ link: ReaderFeedbackLink }>;
  remove(workId: string, linkId: string): Promise<{ deleted: boolean }>;
  summary(workId: string, query?: ReaderFeedbackSummaryQuery): Promise<ReaderFeedbackSummary>;
}

export const readerFeedbackClient: ReaderFeedbackClient = {
  list(workId, query) {
    const parsed = query ? readerFeedbackListQuerySchema.parse(query) : undefined;
    return apiRequest(`${root(workId)}${parsed ? searchParams(parsed) : ''}`, readerFeedbackListResponseSchema);
  },
  create(workId, input) {
    return apiRequest(
      root(workId),
      linkResultSchema,
      json('POST', createReaderFeedbackLinkRequestSchema.parse(input))
    );
  },
  update(workId, linkId, patch) {
    return apiRequest(
      `${root(workId)}/${part(linkId)}`,
      linkResultSchema,
      json('PATCH', updateReaderFeedbackLinkRequestSchema.parse(patch))
    );
  },
  remove(workId, linkId) {
    return apiRequest(`${root(workId)}/${part(linkId)}`, deleteResultSchema, { method: 'DELETE' });
  },
  summary(workId, query) {
    const parsed = query ? readerFeedbackSummaryQuerySchema.parse(query) : undefined;
    return apiRequest(`${root(workId)}/summary${parsed ? searchParams(parsed) : ''}`, readerFeedbackSummarySchema);
  }
};

// ── 反馈条目来源：知识库 reader_feedback 条目（作者级全局 + 当前作品级） ──

export interface ReaderFeedbackEntry {
  id: string;
  title: string;
  excerpt: string;
}

export interface ReaderFeedbackEntrySource {
  list(workId: string): Promise<ReaderFeedbackEntry[]>;
}

/** 默认条目来源：知识库检索接口按 entry_type=reader_feedback 拉取两库 */
export const readerFeedbackEntrySource: ReaderFeedbackEntrySource = {
  async list(workId) {
    const [globalResult, workResult] = await Promise.all([
      knowledgeClient.listEntries({ scope: 'global', types: ['reader_feedback'], limit: 100 }),
      knowledgeClient.listEntries({ scope: 'work', work_id: workId, types: ['reader_feedback'], limit: 100 })
    ]);
    const seen = new Set<string>();
    const items: ReaderFeedbackEntry[] = [];
    for (const item of [...globalResult.items, ...workResult.items]) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      items.push({ id: item.id, title: item.title, excerpt: item.excerpt });
    }
    return items;
  }
};
