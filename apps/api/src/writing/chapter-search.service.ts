import type {
  ChapterNavSearchHit,
  ChapterNavSearchQuery,
  ChapterNavSearchResponse
} from '@storyforge/contracts';
import { NAV_SEARCH_GROUP_DEFAULT } from '@storyforge/contracts';
import { Inject, Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { assertOwnedWork } from './structure.service';

/** 开关关闭时端点返回 404 的错误码（技术方案 §1.3 关闭行为） */
export const CHAPTER_NAV_SEARCH_DISABLED = 'CHAPTER_NAV_SEARCH_DISABLED';
/** 片段上下文半径：命中位置前后各 30 字（02 §五「命中片段给上下文」） */
export const NAV_SEARCH_SNIPPET_RADIUS = 30;
/** 正文候选预取倍数：SQL 粗筛后按真实正文文本复核，留 2 倍余量避免欠采 */
const BODY_CANDIDATE_FACTOR = 2;

const TITLE_MATCH_SQL = `
  SELECT id, title
  FROM chapters
  WHERE work_id = $1 AND title ILIKE $2
  ORDER BY position ASC, id ASC
  LIMIT $3
`;

const BODY_CANDIDATE_SQL = `
  SELECT id, title, document
  FROM chapters
  WHERE work_id = $1 AND document::text ILIKE $2
  ORDER BY position ASC, id ASC
  LIMIT $3
`;

/** ILIKE 通配符转义：关键词按字面匹配，不把 % _ \ 当通配符 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (match) => `\\${match}`);
}

/**
 * 正文纯文本化：拼接 text 节点，块级节点之间以单换行分隔，并收敛连续空白行。
 * 偏移以该纯文本为基准（0 基），与前端高亮使用同一口径。
 */
export function flattenDocumentText(document: unknown): string {
  const parts: string[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const record = node as { type?: unknown; text?: unknown; content?: unknown };
    if (typeof record.text === 'string') parts.push(record.text);
    if (Array.isArray(record.content)) for (const child of record.content) walk(child);
    // 块级边界：doc 与行内节点不加分隔，段落/标题/列表项等块补换行
    if (record.type !== 'doc' && record.type !== 'text') parts.push('\n');
  };
  walk(document);
  return parts.join('').replace(/\n{2,}/g, '\n').trim();
}

/**
 * 定位关键词并截取上下文片段；未命中返回 null。
 * 大小写不敏感，但偏移与片段均基于原文（保留原大小写）。
 */
export function findSearchSnippet(
  text: string,
  query: string,
  radius: number = NAV_SEARCH_SNIPPET_RADIUS
): { snippet: string; offset: number } | null {
  if (query.length === 0) return null;
  const offset = text.toLowerCase().indexOf(query.toLowerCase());
  if (offset < 0) return null;
  const start = Math.max(0, offset - radius);
  const end = Math.min(text.length, offset + query.length + radius);
  const snippet = `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
  return { snippet, offset };
}

@Injectable()
export class ChapterSearchService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  /**
   * 正文检索（GET /works/:workId/search）。
   * 两次查询：标题 LIKE + 正文候选（jsonb 文本粗筛），正文命中在内存按纯文本复核并计算片段/偏移。
   * 只读、不建索引、不重建索引；无结果返回两个空分组（01 §2.3）。
   */
  search(authorId: string, workId: string, query: ChapterNavSearchQuery): Promise<ChapterNavSearchResponse> {
    return this.dataSource.transaction(async (manager) => {
      await assertOwnedWork(manager, workId, authorId);
      return this.run(manager, workId, query);
    });
  }

  private async run(
    manager: EntityManager,
    workId: string,
    query: ChapterNavSearchQuery
  ): Promise<ChapterNavSearchResponse> {
    const limit = query.limit ?? NAV_SEARCH_GROUP_DEFAULT;
    const pattern = `%${escapeLikePattern(query.q)}%`;
    const titles = await manager.query<Array<{ id: string; title: string }>>(TITLE_MATCH_SQL, [
      workId,
      pattern,
      limit
    ]);
    const candidates = await manager.query<Array<{ id: string; title: string; document: unknown }>>(
      BODY_CANDIDATE_SQL,
      [workId, pattern, limit * BODY_CANDIDATE_FACTOR]
    );

    const body: ChapterNavSearchHit[] = [];
    for (const candidate of candidates) {
      if (body.length >= limit) break;
      const hit = findSearchSnippet(flattenDocumentText(candidate.document), query.q);
      // 粗筛可能命中 attrs 等非正文文本，按正文复核后丢弃
      if (!hit) continue;
      body.push({ id: candidate.id, title: candidate.title, snippet: hit.snippet, offset: hit.offset });
    }

    return {
      query: query.q,
      titles: titles.map((row) => ({ id: row.id, title: row.title, snippet: row.title, offset: 0 })),
      body
    };
  }
}
