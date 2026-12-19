import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type {
  ChapterMetaPatchRequest,
  ChapterMetaResponse,
  ChapterPending,
  ChapterStage,
  WorkNavigationResponse
} from '@storyforge/contracts';
import { WorkEntity } from '../database/work.entity';
import { VolumeEntity } from '../database/volume.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { env } from '../config/env';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { countDocumentCharacters } from './work.service';
import { buildWorkNavigation } from './chapter-navigation';
import { ChapterStageService } from './chapter-stage.service';

async function assertOwnedWork(manager: EntityManager, workId: string, authorId: string): Promise<void> {
  const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
  if (!work) throw new NotFoundException('Work not found');
}

// W21 T01/T06 导航聚合与章节元信息（章节导航强化设计 §二 §六）。
// 计数口径：修订 pending/partially_resolved、待办 open/in_progress、评论 open/reopened。
@Injectable()
export class ChapterNavigationService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(ChapterStageService) private readonly stage: ChapterStageService,
    /** 批次 3：CHAPTER_STAGE_PIPELINE 运行态开关；缺省注入（单测直接 new）时回落 env 直读 */
    @Optional()
    @Inject(RuntimeFlagsService)
    private readonly runtimeFlags: RuntimeFlagsService | null = null
  ) {}

  /**
   * CHAPTER_STAGE_PIPELINE（批次 3 写路径开关）：
   * 有 RuntimeFlagsService 时走 `isEnabled('CHAPTER_STAGE_PIPELINE', { authorId, workId })`；
   * `RUNTIME_FLAGS_ENABLED=false` 或未注入时等价 env 直读。
   */
  private async resolveStagePipelineEnabled(authorId: string, workId: string): Promise<boolean> {
    if (!this.runtimeFlags) return env.CHAPTER_STAGE_PIPELINE;
    return this.runtimeFlags.isEnabled('CHAPTER_STAGE_PIPELINE', { authorId, workId });
  }

  navigation(authorId: string, workId: string): Promise<WorkNavigationResponse> {
    return this.dataSource.transaction(async (manager) => {
      await assertOwnedWork(manager, workId, authorId);
      const volumes = await manager.getRepository(VolumeEntity).find({
        where: { work_id: workId },
        order: { position: 'ASC' }
      });
      const chapters = await manager.getRepository(ChapterEntity).find({
        where: { work_id: workId },
        order: { volume_id: 'ASC', position: 'ASC' }
      });
      const ids = chapters.map((chapter) => chapter.id);
      const pending = await this.pendingCounts(manager, ids);

      return buildWorkNavigation(
        workId,
        volumes.map((volume) => ({ id: volume.id, title: volume.title, position: volume.position, word_target: volume.word_target })),
        chapters.map((chapter) => ({
          id: chapter.id,
          volume_id: chapter.volume_id,
          title: chapter.title,
          position: chapter.position,
          stage: chapter.stage as ChapterStage,
          word_count: countDocumentCharacters(chapter.document),
          word_target: chapter.word_target,
          pending: pending.get(chapter.id) ?? emptyPending(),
          last_edited_at: chapter.last_edited_at
        }))
      );
    });
  }

  updateMeta(
    authorId: string,
    workId: string,
    chapterId: string,
    input: ChapterMetaPatchRequest
  ): Promise<ChapterMetaResponse> {
    return this.dataSource.transaction(async (manager) => {
      await assertOwnedWork(manager, workId, authorId);
      const repository = manager.getRepository(ChapterEntity);
      const chapter = await repository.findOneBy({ id: chapterId, work_id: workId });
      if (!chapter) throw new NotFoundException('Chapter not found');
      // W19 T05：阶段流水线开启时，元信息里的阶段写入同样走流转校验与审计；
      // 关闭时保持 W21 的自由赋值语义，既有前端与测试不变。
      const stagePipelineEnabled = await this.resolveStagePipelineEnabled(authorId, workId);
      if (input.stage !== undefined && stagePipelineEnabled) {
        await this.stage.apply(manager, { authorId, workId, chapter, to: input.stage });
      } else if (input.stage !== undefined) {
        chapter.stage = input.stage;
      }
      if (input.word_target !== undefined) chapter.word_target = input.word_target;
      await repository.save(chapter);
      return {
        id: chapter.id,
        stage: chapter.stage as ChapterStage,
        word_target: chapter.word_target,
        last_edited_at: chapter.last_edited_at?.toISOString() ?? null,
        stage_updated_at: chapter.stage_updated_at?.toISOString() ?? null
      };
    });
  }

  /** 一次聚合三类待处理计数（禁止每章 N+1） */
  private async pendingCounts(
    manager: EntityManager,
    chapterIds: string[]
  ): Promise<Map<string, ChapterPending>> {
    const result = new Map<string, ChapterPending>();
    if (chapterIds.length === 0) return result;
    const [revisions, todos, comments] = await Promise.all([
      manager.query(
        `SELECT chapter_id, count(*)::int AS total
           FROM revision_sets
          WHERE chapter_id = ANY($1::uuid[])
            AND status IN ('pending', 'partially_resolved')
          GROUP BY chapter_id`,
        [chapterIds]
      ) as Promise<Array<{ chapter_id: string; total: number }>>,
      manager.query(
        `SELECT chapter_id, count(*)::int AS total
           FROM todos
          WHERE chapter_id = ANY($1::uuid[])
            AND status IN ('open', 'in_progress')
          GROUP BY chapter_id`,
        [chapterIds]
      ) as Promise<Array<{ chapter_id: string; total: number }>>,
      manager.query(
        `SELECT chapter_id, count(*)::int AS total
           FROM comment_threads
          WHERE chapter_id = ANY($1::uuid[])
            AND status IN ('open', 'reopened')
          GROUP BY chapter_id`,
        [chapterIds]
      ) as Promise<Array<{ chapter_id: string; total: number }>>
    ]);
    for (const row of revisions) {
      const entry = result.get(row.chapter_id) ?? emptyPending();
      entry.revisions = row.total;
      result.set(row.chapter_id, entry);
    }
    for (const row of todos) {
      const entry = result.get(row.chapter_id) ?? emptyPending();
      entry.todos = row.total;
      result.set(row.chapter_id, entry);
    }
    for (const row of comments) {
      const entry = result.get(row.chapter_id) ?? emptyPending();
      entry.comments = row.total;
      result.set(row.chapter_id, entry);
    }
    return result;
  }
}

function emptyPending(): ChapterPending {
  return { revisions: 0, todos: 0, comments: 0 };
}
