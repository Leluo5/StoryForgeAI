// M-Ed-6 T06：正文批注与知识引用 · 前端数据访问层。
// 真源：02-技术方案 §2.3 / §7.1、03-任务规划 T06。
// 边界：
//   - 聚合读取只读；写入一律回领域接口（正文引用创建/解除/重挂）；
//   - 所有请求走 apiRequest（统一会话、CSRF 与 Zod 解析）；
//   - 开关 editor.annotationLayer 关闭时由上层（annotation-state / 面板）保证不调用这里。
import { z } from 'zod';
import {
  chapterAnnotationsResponseSchema,
  knowledgeCitationCreateRequestSchema,
  knowledgeCitationCreateResponseSchema,
  knowledgeCitationDetachResponseSchema,
  knowledgeCitationRebindRequestSchema,
  type AnnotationKind,
  type AnnotationState,
  type ChapterAnnotationsResponse,
  type KnowledgeCitationCreateResponse,
  type KnowledgeCitationDetachResponse
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

/** 创建入参：允许省略 citation_type（契约默认 reference），用 Input 类型保留可省略性 */
export type KnowledgeCitationCreateInput = z.input<typeof knowledgeCitationCreateRequestSchema>;
/** 重挂入参（段内相对偏移，均可省略） */
export type KnowledgeCitationRebindInput = z.input<typeof knowledgeCitationRebindRequestSchema>;

const root = '/api/v1/works';
const part = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

/** 聚合读取筛选（未传 kinds/state 表示服务端按白名单返回全部） */
export interface ChapterAnnotationsQuery {
  kinds?: readonly AnnotationKind[] | undefined;
  state?: readonly AnnotationState[] | undefined;
  includeResolved?: boolean | undefined;
}

function querySuffix(query: ChapterAnnotationsQuery): string {
  const params = new URLSearchParams();
  if (query.kinds && query.kinds.length > 0) params.set('kinds', query.kinds.join(','));
  if (query.state && query.state.length > 0) params.set('state', query.state.join(','));
  if (query.includeResolved !== undefined) params.set('includeResolved', String(query.includeResolved));
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

/** 读取本章批注聚合（评论 / 角色 / 知识引用 / 剧情锚点；服务端只读） */
export function fetchChapterAnnotations(
  workId: string,
  chapterId: string,
  query: ChapterAnnotationsQuery = {}
): Promise<ChapterAnnotationsResponse> {
  return apiRequest(
    `${root}/${part(workId)}/chapters/${part(chapterId)}/annotations${querySuffix(query)}`,
    chapterAnnotationsResponseSchema
  );
}

/** 创建正文知识引用（幂等：同 entry + 章 + 段落重复创建返回 created=false） */
export function createKnowledgeCitation(
  workId: string,
  chapterId: string,
  input: KnowledgeCitationCreateInput
): Promise<KnowledgeCitationCreateResponse> {
  return apiRequest(
    `${root}/${part(workId)}/chapters/${part(chapterId)}/knowledge-citations`,
    knowledgeCitationCreateResponseSchema,
    json('POST', knowledgeCitationCreateRequestSchema.parse(input))
  );
}

/** 解除正文知识引用（软删；不自动移除作品库项） */
export function detachKnowledgeCitation(
  workId: string,
  citationId: string
): Promise<KnowledgeCitationDetachResponse> {
  return apiRequest(
    `${root}/${part(workId)}/knowledge-citations/${part(citationId)}`,
    knowledgeCitationDetachResponseSchema,
    { method: 'DELETE' }
  );
}

/** 重挂到同章新段落（跨章由服务端 409 拒绝） */
export function rebindKnowledgeCitation(
  workId: string,
  citationId: string,
  input: KnowledgeCitationRebindInput
): Promise<KnowledgeCitationCreateResponse> {
  return apiRequest(
    `${root}/${part(workId)}/knowledge-citations/${part(citationId)}/rebind`,
    knowledgeCitationCreateResponseSchema,
    json('POST', knowledgeCitationRebindRequestSchema.parse(input))
  );
}
