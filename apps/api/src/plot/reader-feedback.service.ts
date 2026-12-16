import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException
} from '@nestjs/common';
import { DataSource, QueryFailedError, type EntityManager } from 'typeorm';
import type {
  CreateReaderFeedbackLinkRequest,
  ReaderFeedbackLink,
  ReaderFeedbackListQuery,
  ReaderFeedbackSummary,
  ReaderFeedbackSummaryQuery,
  ReaderSignalKind,
  UpdateReaderFeedbackLinkRequest
} from '@storyforge/contracts';
import { READER_FEEDBACK_MAX_LINKS, READER_FEEDBACK_MAX_SPAN } from '@storyforge/contracts';
import { documentToMarkdown } from '@storyforge/editor-schema';
import { ChapterEntity } from '../database/chapter.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { ReaderFeedbackLinkEntity } from '../database/reader-feedback-link.entity';
import { VolumeEntity } from '../database/volume.entity';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from '../revision/audit.service';
import type { ReaderChapterRef, ReaderLinkRef } from './reader-feedback-summary';
import { summarizeReaderFeedback } from './reader-feedback-summary';

// M3c-6 T22 读者反馈服务（读者反馈闭环设计 §4.3 / §6）
// - 条目、章节、作品三层归属校验；区间展开与 200 章上限、500 条上限、唯一约束 409
// - 只读写 reader_feedback_links，不写正文、不改剧情、不触发 AI
// - 汇总与洞察委托纯函数 reader-feedback-summary.ts

export const PLOT_READER_FEEDBACK_DISABLED = 'PLOT_READER_FEEDBACK_DISABLED';

const SIGNAL_RANGE: Record<Exclude<ReaderSignalKind, 'note'>, { min: number; max: number }> = {
  drop_rate: { min: 0, max: 100 },
  retention: { min: 0, max: 100 },
  abandon_rate: { min: 0, max: 100 },
  sentiment: { min: -100, max: 100 }
};

function mapLink(entity: ReaderFeedbackLinkEntity): ReaderFeedbackLink {
  return {
    id: entity.id,
    entry_id: entity.entry_id,
    start_chapter_id: entity.start_chapter_id,
    end_chapter_id: entity.end_chapter_id,
    truncated: entity.truncated,
    signal_kind: entity.signal_kind as ReaderSignalKind,
    metric_value: entity.metric_value === null ? null : Number(entity.metric_value),
    sample_size: entity.sample_size,
    note: entity.note,
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString()
  };
}

function numericValue(entity: ReaderFeedbackLinkEntity): number | null {
  return entity.metric_value === null ? null : Number(entity.metric_value);
}

@Injectable()
export class ReaderFeedbackService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  private async assertOwnedWork(manager: EntityManager, authorId: string, workId: string): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  /** 章节按卷序 → 章序排列，并记录是否已有正文（R-03） */
  private async loadChapters(manager: EntityManager, workId: string): Promise<ReaderChapterRef[]> {
    const volumes = await manager.getRepository(VolumeEntity).find({
      where: { work_id: workId },
      order: { position: 'ASC' }
    });
    const chapters = await manager.getRepository(ChapterEntity).find({
      where: { work_id: workId },
      order: { position: 'ASC' }
    });
    const volumeTitle = new Map(volumes.map((volume) => [volume.id, volume.title]));
    const volumePosition = new Map(volumes.map((volume) => [volume.id, volume.position]));
    const ordered = chapters
      .filter((chapter) => volumePosition.has(chapter.volume_id))
      .sort(
        (a, b) =>
          (volumePosition.get(a.volume_id) ?? 0) - (volumePosition.get(b.volume_id) ?? 0) ||
          a.position - b.position
      );
    return ordered.map((chapter) => ({
      id: chapter.id,
      title: chapter.title,
      volume_title: volumeTitle.get(chapter.volume_id) ?? '',
      has_content: documentToMarkdown(chapter.document).trim().length > 0
    }));
  }

  private async loadLinks(manager: EntityManager, workId: string): Promise<ReaderFeedbackLinkEntity[]> {
    return manager.getRepository(ReaderFeedbackLinkEntity).find({
      where: { work_id: workId },
      order: { created_at: 'ASC' }
    });
  }

  private validateValue(kind: ReaderSignalKind, value: number | null): void {
    if (kind === 'note') {
      if (value !== null) {
        throw new BadRequestException({ code: 'READER_FEEDBACK_VALUE_INVALID', message: '纯备注不能带数值' });
      }
      return;
    }
    if (value === null || !Number.isFinite(value)) {
      throw new BadRequestException({ code: 'READER_FEEDBACK_VALUE_REQUIRED', message: '该信号必须带数值' });
    }
    const range = SIGNAL_RANGE[kind];
    if (value < range.min || value > range.max) {
      throw new BadRequestException({
        code: 'READER_FEEDBACK_VALUE_RANGE',
        message: `${kind} 取值范围 ${range.min}–${range.max}`
      });
    }
    if (Math.round(value * 100) !== value * 100) {
      throw new BadRequestException({ code: 'READER_FEEDBACK_VALUE_SCALE', message: '数值最多两位小数' });
    }
  }

  private async assertEntry(
    manager: EntityManager,
    authorId: string,
    workId: string,
    entryId: string
  ): Promise<void> {
    const entry = await manager
      .getRepository(KnowledgeEntryEntity)
      .createQueryBuilder('entry')
      .where('entry.id = :entryId', { entryId })
      .andWhere('entry.owner_id = :authorId', { authorId })
      .andWhere("entry.library_scope = 'global' OR (entry.library_scope = 'work' AND entry.work_id = :workId)", {
        workId
      })
      .getOne();
    if (!entry) throw new NotFoundException('反馈条目不存在');
    if (entry.entry_type !== 'reader_feedback') {
      throw new UnprocessableEntityException({ code: 'READER_FEEDBACK_ENTRY_TYPE', message: '条目不是读者反馈' });
    }
  }

  /** 章节归属 + 章序 + 区间跨度校验，返回起止章序 */
  private resolveRange(
    chapters: ReaderChapterRef[],
    startChapterId: string,
    endChapterId: string | null
  ): { start: number; end: number } {
    const order = new Map(chapters.map((chapter, index) => [chapter.id, index]));
    const start = order.get(startChapterId);
    if (start === undefined) throw new NotFoundException('起始章节不存在');
    const end = endChapterId === null ? start : order.get(endChapterId);
    if (end === undefined) throw new NotFoundException('结束章节不存在');
    if (start > end) {
      throw new BadRequestException({ code: 'READER_FEEDBACK_RANGE_INVALID', message: '起始章不能晚于结束章' });
    }
    if (end - start + 1 > READER_FEEDBACK_MAX_SPAN) {
      throw new BadRequestException({
        code: 'READER_FEEDBACK_RANGE_TOO_LARGE',
        message: `单条关联最多覆盖 ${READER_FEEDBACK_MAX_SPAN} 章`
      });
    }
    return { start, end };
  }

  private isUniqueViolation(error: unknown): boolean {
    return error instanceof QueryFailedError && (error.driverError as { code?: string })?.code === '23505';
  }

  async list(
    authorId: string,
    workId: string,
    query: ReaderFeedbackListQuery
  ): Promise<{ links: ReaderFeedbackLink[] }> {
    await this.assertOwnedWork(this.dataSource.manager, authorId, workId);
    const chapters = await this.loadChapters(this.dataSource.manager, workId);
    const order = new Map(chapters.map((chapter, index) => [chapter.id, index]));
    const from = query.from_chapter_id ? order.get(query.from_chapter_id) : undefined;
    const to = query.to_chapter_id ? order.get(query.to_chapter_id) : undefined;
    const links = (await this.loadLinks(this.dataSource.manager, workId)).filter((link) => {
      if (query.entry_id && link.entry_id !== query.entry_id) return false;
      if (query.signal_kind && link.signal_kind !== query.signal_kind) return false;
      if (from === undefined && to === undefined) return true;
      const start = order.get(link.start_chapter_id);
      const end = link.end_chapter_id ? order.get(link.end_chapter_id) : start;
      if (start === undefined || end === undefined) return true;
      // 与筛选区间有交集即返回
      return start <= (to ?? chapters.length - 1) && end >= (from ?? 0);
    });
    return { links: links.map(mapLink) };
  }

  async create(
    authorId: string,
    workId: string,
    input: CreateReaderFeedbackLinkRequest
  ): Promise<{ link: ReaderFeedbackLink }> {
    const saved = await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      await this.assertEntry(manager, authorId, workId, input.entry_id);
      const chapters = await this.loadChapters(manager, workId);
      this.resolveRange(chapters, input.start_chapter_id, input.end_chapter_id ?? null);
      this.validateValue(input.signal_kind, input.metric_value ?? null);

      const repository = manager.getRepository(ReaderFeedbackLinkEntity);
      const count = await repository.countBy({ work_id: workId });
      if (count >= READER_FEEDBACK_MAX_LINKS) {
        throw new ConflictException({
          code: 'READER_FEEDBACK_LINK_LIMIT',
          message: `单作品最多 ${READER_FEEDBACK_MAX_LINKS} 条反馈关联`
        });
      }
      try {
        return await repository.save(
          repository.create({
            id: randomUUID(),
            work_id: workId,
            entry_id: input.entry_id,
            start_chapter_id: input.start_chapter_id,
            end_chapter_id: input.end_chapter_id ?? null,
            truncated: false,
            signal_kind: input.signal_kind,
            metric_value: input.metric_value === null || input.metric_value === undefined ? null : input.metric_value.toFixed(2),
            sample_size: input.sample_size ?? null,
            note: input.note,
            created_by: authorId
          })
        );
      } catch (error) {
        if (this.isUniqueViolation(error)) {
          throw new ConflictException({
            code: 'READER_FEEDBACK_LINK_DUPLICATE',
            message: '同一区间与信号已存在关联'
          });
        }
        throw error;
      }
    });

    await this.audit.record(
      authorId,
      'reader_feedback_link_create',
      'reader_feedback_link',
      saved.id,
      {
        work_id: workId,
        entry_id: saved.entry_id,
        link_id: saved.id,
        action: 'create'
      },
      workId
    );
    return { link: mapLink(saved) };
  }

  async update(
    authorId: string,
    workId: string,
    linkId: string,
    input: UpdateReaderFeedbackLinkRequest
  ): Promise<{ link: ReaderFeedbackLink }> {
    const saved = await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const repository = manager.getRepository(ReaderFeedbackLinkEntity);
      const link = await repository.createQueryBuilder('link')
        .setLock('pessimistic_write')
        .where('link.id = :linkId', { linkId })
        .andWhere('link.work_id = :workId', { workId })
        .getOne();
      if (!link) throw new NotFoundException('反馈关联不存在');

      const kind = (input.signal_kind ?? link.signal_kind) as ReaderSignalKind;
      const metric = input.metric_value !== undefined ? input.metric_value : numericValue(link);
      const startChapterId = input.start_chapter_id ?? link.start_chapter_id;
      const endChapterId = input.end_chapter_id !== undefined ? input.end_chapter_id : link.end_chapter_id;
      const chapters = await this.loadChapters(manager, workId);
      this.resolveRange(chapters, startChapterId, endChapterId);
      this.validateValue(kind, metric);

      link.signal_kind = kind;
      link.metric_value = metric === null ? null : metric.toFixed(2);
      link.start_chapter_id = startChapterId;
      link.end_chapter_id = endChapterId;
      // 显式传 truncated 优先；重新给出结束章时默认清除失效标记（RF-13）
      if (input.truncated !== undefined) link.truncated = input.truncated;
      else if (input.end_chapter_id !== undefined && input.end_chapter_id !== null) link.truncated = false;
      if (input.sample_size !== undefined) link.sample_size = input.sample_size;
      if (input.note !== undefined) link.note = input.note;
      try {
        return await repository.save(link);
      } catch (error) {
        if (this.isUniqueViolation(error)) {
          throw new ConflictException({
            code: 'READER_FEEDBACK_LINK_DUPLICATE',
            message: '同一区间与信号已存在关联'
          });
        }
        throw error;
      }
    });

    await this.audit.record(
      authorId,
      'reader_feedback_link_update',
      'reader_feedback_link',
      saved.id,
      { work_id: workId, entry_id: saved.entry_id, link_id: saved.id, action: 'update' },
      workId
    );
    return { link: mapLink(saved) };
  }

  async remove(authorId: string, workId: string, linkId: string): Promise<{ deleted: boolean }> {
    await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const repository = manager.getRepository(ReaderFeedbackLinkEntity);
      const link = await repository.findOneBy({ id: linkId, work_id: workId });
      if (!link) throw new NotFoundException('反馈关联不存在');
      await repository.delete({ id: linkId, work_id: workId });
      await this.audit.record(
        authorId,
        'reader_feedback_link_delete',
        'reader_feedback_link',
        linkId,
        { work_id: workId, entry_id: link.entry_id, link_id: linkId, action: 'delete' },
        workId,
        manager
      );
    });
    return { deleted: true };
  }

  async summary(
    authorId: string,
    workId: string,
    query: ReaderFeedbackSummaryQuery
  ): Promise<ReaderFeedbackSummary> {
    await this.assertOwnedWork(this.dataSource.manager, authorId, workId);
    const chapters = await this.loadChapters(this.dataSource.manager, workId);
    const order = new Map(chapters.map((chapter, index) => [chapter.id, index]));
    if (query.from_chapter_id && !order.has(query.from_chapter_id)) {
      throw new BadRequestException({ code: 'READER_FEEDBACK_RANGE_INVALID', message: '起始章不存在' });
    }
    if (query.to_chapter_id && !order.has(query.to_chapter_id)) {
      throw new BadRequestException({ code: 'READER_FEEDBACK_RANGE_INVALID', message: '结束章不存在' });
    }
    const entities = await this.loadLinks(this.dataSource.manager, workId);
    const links: ReaderLinkRef[] = entities.map((entity) => ({
      id: entity.id,
      entry_id: entity.entry_id,
      start_chapter_id: entity.start_chapter_id,
      end_chapter_id: entity.end_chapter_id,
      truncated: entity.truncated,
      signal_kind: entity.signal_kind as ReaderSignalKind,
      metric_value: numericValue(entity),
      sample_size: entity.sample_size,
      updated_at: entity.updated_at.toISOString()
    }));
    return summarizeReaderFeedback(chapters, links, {
      from_chapter_id: query.from_chapter_id,
      to_chapter_id: query.to_chapter_id,
      signal_kind: query.signal_kind
    });
  }
}
