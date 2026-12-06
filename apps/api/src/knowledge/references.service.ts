// M3c-5 T12 引用预检服务
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §5.5
// 职责：按 entry_id 统计被哪些作品引用（引用预检），供删除前确认影响面。
// 边界：纯查询 + 归属校验；不写 controller 路由，不写前端（T13 负责 UI）。

import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import type { KnowledgeReferencesPreview } from '@storyforge/contracts';
import { KnowledgeWorkRefEntity } from '../database/knowledge-work-ref.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { WorkEntity } from '../database/work.entity';

@Injectable()
export class KnowledgeReferencesService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  /**
   * 引用预检：返回单个全局条目被哪些作品引用，按 ref_count 降序。
   * 与 T11 计数口径一致（按 work_id 聚合，跨作者不可见），total_refs 为全部引用次数。
   * 条目不存在或非本人全局条目 → 404。
   */
  async previewReferences(authorId: string, entryId: string): Promise<KnowledgeReferencesPreview> {
    const entry = await this.dataSource.getRepository(KnowledgeEntryEntity).findOneBy({ id: entryId });
    if (!entry) throw new NotFoundException('Knowledge entry not found');
    if (entry.owner_id !== authorId) throw new NotFoundException('Knowledge entry not found or not owned');

    const refs = await this.dataSource.getRepository(KnowledgeWorkRefEntity).find({
      where: { entry_id: entryId }
    });
    const workIds = [...new Set(refs.map((r) => r.work_id))];

    const workTitles: Record<string, string> = {};
    if (workIds.length) {
      const works = await this.dataSource.getRepository(WorkEntity).find({ where: { id: In(workIds) } });
      for (const w of works) workTitles[w.id] = w.title;
    }

    const refCountByWork = new Map<string, number>();
    for (const ref of refs) {
      refCountByWork.set(ref.work_id, (refCountByWork.get(ref.work_id) ?? 0) + 1);
    }

    const references = workIds
      .map((workId) => ({
        work_id: workId,
        work_title: workTitles[workId] ?? '',
        ref_count: refCountByWork.get(workId) ?? 0
      }))
      .filter((r) => r.ref_count > 0)
      .sort((a, b) => b.ref_count - a.ref_count);

    return {
      entry_id: entryId,
      references,
      total_refs: refs.length
    };
  }
}
