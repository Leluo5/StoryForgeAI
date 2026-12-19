import { randomUUID } from 'node:crypto';
import { Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource } from 'typeorm';
import type { ChapterDraftOrigin } from '@storyforge/contracts';
import { ChapterDraftOriginEntity } from '../database/chapter-draft-origin.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { WorkEntity } from '../database/work.entity';
import { env } from '../config/env';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { changedParagraphPids, paragraphTextMap } from './draft-origin.diff';

export const DRAFT_TRACE_DISABLED = 'PLOT_DRAFT_TRACE_DISABLED';

export interface DraftOriginRecordInput {
  /** 批次 3：运行态开关解析上下文（作者维度）；缺省时按作品维度解析 */
  authorId?: string;
  workId: string;
  chapterId: string;
  sourceType: ChapterDraftOrigin['source_type'];
  sourceId: string | null;
  fromVersion: number;
  toVersion: number;
  summary: string;
  before?: unknown;
  after: unknown;
}

function mapOrigin(entity: ChapterDraftOriginEntity): ChapterDraftOrigin {
  return {
    id: entity.id,
    work_id: entity.work_id,
    chapter_id: entity.chapter_id,
    paragraph_pid: entity.paragraph_pid,
    source_type: entity.source_type,
    source_id: entity.source_id,
    from_version: entity.from_version,
    to_version: entity.to_version,
    summary: entity.summary,
    created_at: entity.created_at.toISOString(),
    superseded_at: entity.superseded_at?.toISOString() ?? null
  };
}

/**
 * W25b F5 §2.12 草稿来源服务。
 *
 * - 只记录 pid + 来源 + 版本区间 + 摘要，不复制正文、不保存 prompt；
 * - 每段一条当前记录（superseded_at 为空），新写入先把旧当前记录标 superseded；
 * - 接受 AI 修订 / 手工保存 / 导入三个写入点；开关关闭时不写；
 * - 写入失败不阻塞正文，由调用方捕获并记审计（页面显示未知）。
 */
@Injectable()
export class DraftOriginService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    /** 批次 3：PLOT_DRAFT_TRACE 运行态开关；缺省注入（单测直接 new）时回落 env 直读 */
    @Optional()
    @Inject(RuntimeFlagsService)
    private readonly runtimeFlags: RuntimeFlagsService | null = null
  ) {}

  /**
   * PLOT_DRAFT_TRACE（批次 3 写路径开关）：
   * 有 RuntimeFlagsService 时走 `isEnabled('PLOT_DRAFT_TRACE', { authorId, workId })`（按作品灰度）；
   * `RUNTIME_FLAGS_ENABLED=false` 或未注入时等价 env 直读。
   */
  private async traceEnabled(input: { authorId?: string; workId: string }): Promise<boolean> {
    if (!this.runtimeFlags) return env.PLOT_DRAFT_TRACE;
    return this.runtimeFlags.isEnabled('PLOT_DRAFT_TRACE', {
      authorId: input.authorId,
      workId: input.workId
    });
  }

  /** 按文档对比写入手工/AI 变更来源：只给新增或文本变化的段落建记录 */
  async recordDocumentChange(
    manager: EntityManager,
    input: DraftOriginRecordInput
  ): Promise<number> {
    if (!(await this.traceEnabled(input))) return 0;
    const pids = changedParagraphPids(input.before, input.after);
    if (!pids || pids.length === 0) return 0;
    return this.recordParagraphs(manager, input, pids);
  }

  /** 导入：整章所有段落记为 import 来源 */
  async recordChapterImport(
    manager: EntityManager,
    input: Omit<DraftOriginRecordInput, 'before' | 'sourceType' | 'sourceId' | 'summary'> & {
      importBatchId: string;
      summary?: string;
    }
  ): Promise<number> {
    if (!(await this.traceEnabled(input))) return 0;
    const map = paragraphTextMap(input.after);
    if (!map) return 0;
    return this.recordParagraphs(
      manager,
      {
        ...input,
        sourceType: 'import',
        sourceId: input.importBatchId,
        summary: input.summary ?? '导入'
      },
      Array.from(map.keys())
    );
  }

  async recordParagraphs(
    manager: EntityManager,
    input: DraftOriginRecordInput,
    pids: string[]
  ): Promise<number> {
    if (!(await this.traceEnabled(input))) return 0;
    if (pids.length === 0) return 0;
    const repository = manager.getRepository(ChapterDraftOriginEntity);
    const now = new Date();
    await repository
      .createQueryBuilder()
      .update()
      .set({ superseded_at: now })
      .where('chapter_id = :chapterId', { chapterId: input.chapterId })
      .andWhere('paragraph_pid IN (:...pids)', { pids })
      .andWhere('superseded_at IS NULL')
      .execute();
    const rows = pids.map((pid) =>
      repository.create({
        id: randomUUID(),
        work_id: input.workId,
        chapter_id: input.chapterId,
        paragraph_pid: pid,
        source_type: input.sourceType,
        source_id: input.sourceId,
        from_version: Math.max(0, input.fromVersion),
        to_version: Math.max(0, input.toVersion),
        summary: input.summary.slice(0, 200),
        superseded_at: null
      })
    );
    await repository.save(rows);
    return rows.length;
  }

  /** 当前来源：pid 为空返回本章全部 */
  async list(
    authorId: string,
    workId: string,
    chapterId: string,
    pid?: string
  ): Promise<{ chapter_id: string; origins: ChapterDraftOrigin[] }> {
    await this.assertOwnedChapter(this.dataSource.manager, authorId, workId, chapterId);
    const qb = this.dataSource.getRepository(ChapterDraftOriginEntity).createQueryBuilder('origin')
      .where('origin.chapter_id = :chapterId', { chapterId })
      .andWhere('origin.work_id = :workId', { workId })
      .andWhere('origin.superseded_at IS NULL');
    if (pid) qb.andWhere('origin.paragraph_pid = :pid', { pid });
    const origins = await qb.orderBy('origin.created_at', 'ASC').getMany();
    return { chapter_id: chapterId, origins: origins.map(mapOrigin) };
  }

  /** 历史链：含已被替代的记录，按时间倒序 */
  async history(
    authorId: string,
    workId: string,
    chapterId: string,
    pid: string
  ): Promise<{ chapter_id: string; paragraph_pid: string; origins: ChapterDraftOrigin[] }> {
    await this.assertOwnedChapter(this.dataSource.manager, authorId, workId, chapterId);
    const origins = await this.dataSource.getRepository(ChapterDraftOriginEntity).find({
      where: { chapter_id: chapterId, work_id: workId, paragraph_pid: pid },
      order: { created_at: 'DESC' }
    });
    return { chapter_id: chapterId, paragraph_pid: pid, origins: origins.map(mapOrigin) };
  }

  private async assertOwnedChapter(
    manager: EntityManager,
    authorId: string,
    workId: string,
    chapterId: string
  ): Promise<ChapterEntity> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
    const chapter = await manager.getRepository(ChapterEntity).findOneBy({ id: chapterId, work_id: workId });
    if (!chapter) throw new NotFoundException('章节不存在');
    return chapter;
  }
}
