import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { commentAnchorSchema, type AnnotationRef } from '@storyforge/contracts';
import type { AnnotationAdapter, AnnotationQueryContext } from './annotation.types';

// M-Ed-6 T03 评论适配器（设计 02 §4.3）
// 数据源：comment_threads（只取 parent_id IS NULL 的线程）。
// 口径：
//   - anchor 为文档级偏移（offsetBase='doc'），quote/before/after 各截断 120 字；
//   - 已解决评论默认不返回（includeResolved=true 或显式请求 state=hidden 时以 hidden 返回）；
//   - anchor_status='orphaned' → state='orphaned'（仍可进面板）；
//   - stale 由前端按 original_text 校验，服务端固定 false。

const QUOTE_MAX = 120;

interface CommentRow {
  id: string;
  anchor: unknown;
  content: string;
  status: 'open' | 'resolved' | 'reopened';
  anchor_status: 'attached' | 'orphaned';
  updated_at: Date | string;
}

function truncate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return value.length > QUOTE_MAX ? value.slice(0, QUOTE_MAX) : value;
}

@Injectable()
export class CommentAnnotationAdapter implements AnnotationAdapter {
  readonly name = 'comment';
  readonly kinds = ['comment'] as const;

  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  async load(context: AnnotationQueryContext): Promise<AnnotationRef[]> {
    const rows: CommentRow[] = await this.dataSource.query(
      `SELECT id, anchor, content, status, anchor_status, updated_at
       FROM comment_threads
       WHERE chapter_id = $1 AND parent_id IS NULL
       ORDER BY created_at ASC`,
      [context.chapterId]
    );
    const annotations: AnnotationRef[] = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      const anchor = commentAnchorSchema.safeParse(row.anchor);
      if (!anchor.success) continue;
      const resolved = row.status === 'resolved';
      if (resolved && !context.includeResolved && !context.states?.has('hidden')) continue;
      annotations.push({
        id: row.id,
        kind: 'comment',
        chapter_id: context.chapterId,
        anchor: {
          type: 'range',
          offsetBase: 'doc',
          start: anchor.data.start,
          end: anchor.data.end,
          quote: truncate(anchor.data.original_text),
          before: truncate(anchor.data.before_text),
          after: truncate(anchor.data.after_text),
          version: anchor.data.version
        },
        source: {
          type: 'comment_thread',
          id: row.id,
          label: truncate(row.content) ?? '评论',
          status: row.status,
          jump: { surface: 'comment', id: row.id }
        },
        state: resolved ? 'hidden' : row.anchor_status === 'orphaned' ? 'orphaned' : 'active',
        stale: false,
        priority: 'P1',
        form: 'gutter',
        updated_at: new Date(row.updated_at).toISOString()
      });
    }
    return annotations;
  }
}
