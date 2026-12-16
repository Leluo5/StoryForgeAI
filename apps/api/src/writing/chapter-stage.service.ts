import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  isChapterStageTransitionAllowed,
  type ChapterStage,
  type ChapterStagePatchRequest,
  type ChapterStagePatchResponse
} from '@storyforge/contracts';
import { WorkEntity } from '../database/work.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { AuditService } from '../revision/audit.service';

export const ILLEGAL_STAGE_TRANSITION = 'ILLEGAL_STAGE_TRANSITION';

export interface ApplyStageInput {
  authorId: string;
  workId: string;
  chapter: ChapterEntity;
  to: ChapterStage;
  reason?: string | undefined;
}

// W19 T05 章节阶段流水线（工作台强化设计 §四）。
// 只改 chapters.stage / stage_updated_at，不触碰正文、版本与发布态；
// 流转规则来自 contracts（两端共用），回退与前进均写审计。
@Injectable()
export class ChapterStageService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  transition(
    authorId: string,
    workId: string,
    chapterId: string,
    input: ChapterStagePatchRequest
  ): Promise<ChapterStagePatchResponse> {
    return this.dataSource.transaction(async (manager) => {
      const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
      if (!work) throw new NotFoundException('Work not found');
      const chapter = await manager.getRepository(ChapterEntity).findOneBy({ id: chapterId, work_id: workId });
      if (!chapter) throw new NotFoundException('Chapter not found');
      return this.apply(manager, { authorId, workId, chapter, to: input.stage, reason: input.reason });
    });
  }

  /** 事务内复用：调用方已持有 manager 与已校验的章节实体 */
  async apply(manager: EntityManager, input: ApplyStageInput): Promise<ChapterStagePatchResponse> {
    const previous = input.chapter.stage as ChapterStage;
    const target = input.to;
    if (!isChapterStageTransitionAllowed(previous, target)) {
      throw new ConflictException({
        code: ILLEGAL_STAGE_TRANSITION,
        message: `不允许从 ${previous} 流转到 ${target}`,
        previous_stage: previous,
        stage: target
      });
    }
    const changed = previous !== target;
    const now = new Date();
    if (changed) {
      input.chapter.stage = target;
      input.chapter.stage_updated_at = now;
      await manager.save(input.chapter);
      await this.audit.record(
        input.authorId,
        'chapter_stage_change',
        'chapter',
        input.chapter.id,
        {
          from: previous,
          to: target,
          reverted: isBackward(previous, target),
          ...(input.reason ? { reason: input.reason } : {})
        },
        input.workId,
        manager
      );
    } else if (!input.chapter.stage_updated_at) {
      input.chapter.stage_updated_at = now;
      await manager.save(input.chapter);
    }
    return {
      id: input.chapter.id,
      stage: input.chapter.stage as ChapterStage,
      previous_stage: previous,
      reverted: changed && isBackward(previous, target),
      stage_updated_at: (input.chapter.stage_updated_at ?? now).toISOString()
    };
  }
}

/** 回退：目标阶段序号小于原阶段序号 */
function isBackward(from: ChapterStage, to: ChapterStage): boolean {
  const order: ChapterStage[] = ['draft', 'revising', 'pending_publish', 'published'];
  return order.indexOf(to) < order.indexOf(from);
}
