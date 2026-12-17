import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { ChapterContextResponse, ChapterKnowledgeRef, ChapterPlotNodeRef } from '@storyforge/contracts';
import { WorkEntity } from '../database/work.entity';
import { ChapterEntity } from '../database/chapter.entity';

// W21 T07 章节跨模块联动（章节导航强化设计 §七）。
// 剧情节点：直接读 plot_node_text_anchors（无锚点 → 空数组，前端降级为只跳章节）；
// 知识条目：复用作品引用账本 knowledge_work_refs，不新建章节关联表。
@Injectable()
export class ChapterContextService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  async context(authorId: string, workId: string, chapterId: string): Promise<ChapterContextResponse> {
    const manager = this.dataSource.manager;
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('Work not found');
    const chapter = await manager.getRepository(ChapterEntity).findOneBy({ id: chapterId, work_id: workId });
    if (!chapter) throw new NotFoundException('Chapter not found');

    const [plotRows, knowledgeRows] = await Promise.all([
      manager.query(
        `SELECT anchor.node_id, node.title, anchor.paragraph_pid, anchor.excerpt, anchor.status
           FROM plot_node_text_anchors anchor
           LEFT JOIN plot_nodes node ON node.id = anchor.node_id
          WHERE anchor.work_id = $1 AND anchor.chapter_id = $2
          ORDER BY anchor.created_at ASC`,
        [workId, chapterId]
      ) as Promise<Array<{
        node_id: string;
        title: string | null;
        paragraph_pid: string;
        excerpt: string;
        status: 'active' | 'invalid';
      }>>,
      manager.query(
        `SELECT ref.id AS ref_id,
                COALESCE(entry.title, ref.snapshot_title) AS title,
                COALESCE(entry.entry_type, ref.snapshot_type) AS entry_type,
                ref.entry_id,
                entry.deleted_at
           FROM knowledge_work_refs ref
           LEFT JOIN knowledge_entries entry
             ON entry.id = ref.entry_id AND entry.owner_id = ref.owner_id
          WHERE ref.work_id = $1 AND ref.owner_id = $2
          ORDER BY ref.pinned DESC, ref.updated_at DESC`,
        [workId, authorId]
      ) as Promise<Array<{
        ref_id: string;
        title: string;
        entry_type: string;
        entry_id: string | null;
        deleted_at: Date | null;
      }>>
    ]);

    const plotNodes: ChapterPlotNodeRef[] = plotRows.map((row) => ({
      node_id: row.node_id,
      title: row.title ?? '',
      paragraph_pid: row.paragraph_pid,
      excerpt: row.excerpt,
      status: row.status
    }));
    const knowledgeRefs: ChapterKnowledgeRef[] = knowledgeRows.map((row) => ({
      ref_id: row.ref_id,
      entry_id: row.entry_id,
      title: row.title,
      entry_type: row.entry_type,
      ref_status: !row.entry_id ? 'invalid' : row.deleted_at ? 'source_deleted' : 'active'
    }));

    return { chapter_id: chapterId, plot_nodes: plotNodes, knowledge_refs: knowledgeRefs };
  }
}
