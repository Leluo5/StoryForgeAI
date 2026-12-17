import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AnnotationRef, KnowledgeCitationStatus } from '@storyforge/contracts';
import type { AnnotationAdapter, AnnotationQueryContext } from './annotation.types';

// M-Ed-6 T03 正文知识引用适配器（设计 02 §4.3 / §六）
// 数据源：knowledge_text_citations + knowledge_entries。
// 口径：
//   - 状态派生：detached_at → detached；entry_id 为空 → invalid；条目 deleted_at → source_deleted；否则 active；
//   - source_deleted / invalid 在批注读模型统一映射为 state='source_missing'，source.status 保留原值；
//   - entry_id 为空时 source.id 取 citation id，标题用快照（前端按 source_missing 禁用跳转）；
//   - 已解除引用默认不返回（显式 state=detached 时返回）。

interface CitationRow {
  id: string;
  entry_id: string | null;
  entry_title_snapshot: string;
  entry_type_snapshot: string;
  paragraph_pid: string;
  excerpt: string;
  citation_type: string;
  detached_at: Date | string | null;
  updated_at: Date | string;
  entry_title: string | null;
  entry_type: string | null;
  deleted_at: Date | string | null;
}

@Injectable()
export class KnowledgeCitationAdapter implements AnnotationAdapter {
  readonly name = 'knowledge_citation';
  readonly kinds = ['knowledge_citation'] as const;

  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  async load(context: AnnotationQueryContext): Promise<AnnotationRef[]> {
    const rows: CitationRow[] = await this.dataSource.query(
      `SELECT c.id, c.entry_id, c.entry_title_snapshot, c.entry_type_snapshot,
              c.paragraph_pid, c.excerpt, c.citation_type, c.detached_at, c.updated_at,
              e.title AS entry_title, e.entry_type AS entry_type, e.deleted_at
       FROM knowledge_text_citations c
       LEFT JOIN knowledge_entries e ON e.id = c.entry_id
       WHERE c.work_id = $1 AND c.chapter_id = $2
       ORDER BY c.created_at ASC`,
      [context.workId, context.chapterId]
    );

    const annotations: AnnotationRef[] = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      const detached = row.detached_at !== null;
      if (detached && !context.states?.has('detached')) continue;

      const status: KnowledgeCitationStatus = detached
        ? 'detached'
        : row.entry_id === null
          ? 'invalid'
          : row.deleted_at !== null
            ? 'source_deleted'
            : 'active';
      const sourceMissing = status === 'invalid' || status === 'source_deleted';
      const sourceId = row.entry_id ?? row.id;

      annotations.push({
        id: row.id,
        kind: 'knowledge_citation',
        chapter_id: context.chapterId,
        anchor: {
          type: 'paragraph',
          pid: row.paragraph_pid,
          excerpt: row.excerpt.slice(0, 120)
        },
        source: {
          type: 'knowledge_entry',
          id: sourceId,
          label: (row.entry_title ?? row.entry_title_snapshot).slice(0, 200),
          status,
          jump: { surface: 'knowledge', id: sourceId }
        },
        state: detached ? 'detached' : sourceMissing ? 'source_missing' : 'active',
        stale: sourceMissing,
        priority: 'P2',
        form: 'gutter',
        updated_at: new Date(row.updated_at).toISOString()
      });
    }
    return annotations;
  }
}
