// W25a F1 §2.8 伏笔台账 —— 服务层（剧情强化设计-2.8至2.13 §二）。
// 产品口径：
//   - 单作品硬上限 500 条，超出 409 并提示清理；
//   - 逾期 = 计划回收章序 < 全书跨卷最大章序，且状态仍为 planted / reinforced；
//     含空章与未发布章，章节重排后按新 position 实时重算（不落库、不缓存）；
//   - 事件 append-only；章节删除只置空 chapter_id，标题快照保留。
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource } from 'typeorm';
import type {
  Foreshadow,
  ForeshadowEvent,
  ForeshadowEventCreateRequest,
  ForeshadowListQuery,
  ForeshadowListResponse,
  ForeshadowMutationResponse,
  ForeshadowPatchRequest
} from '@storyforge/contracts';
import { FORESHADOW_LIMIT, foreshadowCreateRequestSchema } from '@storyforge/contracts';
import type { z } from 'zod';
import { WorkEntity } from '../database/work.entity';
import { VolumeEntity } from '../database/volume.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotForeshadowEntity } from '../database/plot-foreshadow.entity';
import { PlotForeshadowEventEntity } from '../database/plot-foreshadow-event.entity';
import { AuditService } from '../revision/audit.service';
import { buildChapterOrder } from './chapter-order';

export const FORESHADOW_NOT_ABANDONED = 'FORESHADOW_NOT_ABANDONED';
export const FORESHADOW_TERMINAL_STATUS = ['paid_off', 'abandoned'] as const;

interface ForeshadowView {
  order: Map<string, number>;
  maxOrder: number | null;
  chapterTitles: Map<string, string>;
}

/** 创建入参用 z.input：importance 有默认值，调用方可不传 */
type ForeshadowCreateInput = z.input<typeof foreshadowCreateRequestSchema>;

@Injectable()
export class ForeshadowService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Optional() @Inject(AuditService) private readonly audit?: AuditService
  ) {}

  private async assertOwnedWork(manager: EntityManager, authorId: string, workId: string): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  private async assertForeshadowInWork(
    manager: EntityManager,
    workId: string,
    foreshadowId: string
  ): Promise<PlotForeshadowEntity> {
    const found = await manager.getRepository(PlotForeshadowEntity).findOneBy({ id: foreshadowId, work_id: workId });
    if (!found) throw new NotFoundException('伏笔不存在');
    return found;
  }

  /** 章节必须存在且属于本作品；跨作品 404 */
  private async assertChapterInWork(
    manager: EntityManager,
    workId: string,
    chapterId: string
  ): Promise<ChapterEntity> {
    const chapter = await manager.getRepository(ChapterEntity).findOneBy({ id: chapterId });
    if (!chapter || chapter.work_id !== workId) throw new NotFoundException('章节不存在');
    return chapter;
  }

  /** 节点必须存在且属于本作品剧情树；跨作品 404 */
  private async assertNodeInWork(manager: EntityManager, workId: string, nodeId: string): Promise<void> {
    const node = await manager.getRepository(PlotNodeEntity).findOneBy({ id: nodeId });
    if (!node) throw new NotFoundException('剧情节点不存在');
    const tree = await manager.getRepository(PlotTreeEntity).findOneBy({ id: node.tree_id });
    if (!tree || tree.work_id !== workId) throw new NotFoundException('剧情节点不存在');
  }

  /** 章序与章节标题：章序口径复用 chapter-order（卷 position 优先） */
  private async buildView(manager: EntityManager, workId: string): Promise<ForeshadowView> {
    const [volumes, chapters] = await Promise.all([
      manager.getRepository(VolumeEntity).find({ where: { work_id: workId } }),
      manager.getRepository(ChapterEntity).find({ where: { work_id: workId } })
    ]);
    const order = buildChapterOrder(volumes, chapters);
    let maxOrder: number | null = null;
    for (const value of order.values()) {
      if (maxOrder === null || value > maxOrder) maxOrder = value;
    }
    return {
      order,
      maxOrder,
      chapterTitles: new Map(chapters.map((chapter) => [chapter.id, chapter.title]))
    };
  }

  /** 逾期判定：只看非终态伏笔；计划回收章缺失或无章序时不判逾期 */
  private overdueOf(entity: PlotForeshadowEntity, view: ForeshadowView): { overdue: boolean; chapters: number } {
    if (entity.status !== 'planted' && entity.status !== 'reinforced') {
      return { overdue: false, chapters: 0 };
    }
    if (!entity.expected_payoff_chapter_id) return { overdue: false, chapters: 0 };
    const payoffOrder = view.order.get(entity.expected_payoff_chapter_id);
    if (payoffOrder === undefined || view.maxOrder === null) return { overdue: false, chapters: 0 };
    if (payoffOrder >= view.maxOrder) return { overdue: false, chapters: 0 };
    return { overdue: true, chapters: view.maxOrder - payoffOrder };
  }

  private toForeshadow(entity: PlotForeshadowEntity, view: ForeshadowView): Foreshadow {
    const overdue = this.overdueOf(entity, view);
    return {
      id: entity.id,
      work_id: entity.work_id,
      node_id: entity.node_id,
      title: entity.title,
      summary: entity.summary,
      importance: entity.importance as Foreshadow['importance'],
      status: entity.status as Foreshadow['status'],
      expected_payoff_chapter_id: entity.expected_payoff_chapter_id,
      expected_payoff_chapter_title: entity.expected_payoff_chapter_id
        ? view.chapterTitles.get(entity.expected_payoff_chapter_id) ?? null
        : null,
      overdue: overdue.overdue,
      overdue_chapters: overdue.chapters,
      created_by: entity.created_by,
      version: entity.version,
      created_at: entity.created_at.toISOString(),
      updated_at: entity.updated_at.toISOString()
    };
  }

  private toEvent(entity: PlotForeshadowEventEntity): ForeshadowEvent {
    return {
      id: entity.id,
      foreshadow_id: entity.foreshadow_id,
      kind: entity.kind as ForeshadowEvent['kind'],
      chapter_id: entity.chapter_id,
      chapter_title_snapshot: entity.chapter_title_snapshot,
      paragraph_pid: entity.paragraph_pid,
      note: entity.note,
      created_by: entity.created_by,
      created_at: entity.created_at.toISOString()
    };
  }

  /** 列表：状态 / 章节 / 逾期 / 关键字过滤；overdue 实时计算，不缓存 */
  async list(workId: string, authorId: string, query: ForeshadowListQuery): Promise<ForeshadowListResponse> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const view = await this.buildView(manager, workId);
      const qb = manager
        .getRepository(PlotForeshadowEntity)
        .createQueryBuilder('f')
        .where('f.work_id = :workId', { workId });
      if (query.status) qb.andWhere('f.status = :status', { status: query.status });
      if (query.chapterId) {
        qb.andWhere(
          `EXISTS (
             SELECT 1 FROM plot_foreshadow_events e
              WHERE e.foreshadow_id = f.id AND e.work_id = f.work_id AND e.chapter_id = :chapterId
           )`,
          { chapterId: query.chapterId }
        );
      }
      if (query.q) {
        qb.andWhere('(f.title ILIKE :q OR f.summary ILIKE :q)', { q: `%${query.q}%` });
      }
      qb.orderBy('f.created_at', 'DESC');
      let rows = await qb.getMany();
      const mapped = rows.map((row) => this.toForeshadow(row, view));
      if (query.overdue === 'true') {
        const filtered = mapped.filter((item) => item.overdue);
        return { foreshadows: filtered, total: filtered.length, limit: FORESHADOW_LIMIT };
      }
      return { foreshadows: mapped, total: mapped.length, limit: FORESHADOW_LIMIT };
    });
  }

  /** 新建伏笔 + 首条 planted 事件（同一事务）；硬上限 500 */
  async create(
    workId: string,
    authorId: string,
    input: ForeshadowCreateInput
  ): Promise<ForeshadowMutationResponse> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const repository = manager.getRepository(PlotForeshadowEntity);
      const count = await repository.countBy({ work_id: workId });
      if (count >= FORESHADOW_LIMIT) {
        throw new ConflictException({
          code: 'FORESHADOW_LIMIT',
          message: `单作品伏笔不超过 ${FORESHADOW_LIMIT} 条，请先回收或放弃旧伏笔`
        });
      }
      if (input.node_id) await this.assertNodeInWork(manager, workId, input.node_id);
      if (input.expected_payoff_chapter_id) {
        await this.assertChapterInWork(manager, workId, input.expected_payoff_chapter_id);
      }
      let chapterTitle = '';
      if (input.chapter_id) {
        const chapter = await this.assertChapterInWork(manager, workId, input.chapter_id);
        chapterTitle = chapter.title;
      }

      const saved = await repository.save(
        repository.create({
          id: crypto.randomUUID(),
          work_id: workId,
          node_id: input.node_id ?? null,
          title: input.title,
          summary: input.summary ?? '',
          importance: input.importance ?? 'P1',
          status: 'planted',
          expected_payoff_chapter_id: input.expected_payoff_chapter_id ?? null,
          created_by: authorId,
          version: 1
        })
      );
      const eventRepository = manager.getRepository(PlotForeshadowEventEntity);
      const event = await eventRepository.save(
        eventRepository.create({
          id: crypto.randomUUID(),
          work_id: workId,
          foreshadow_id: saved.id,
          kind: 'planted',
          chapter_id: input.chapter_id ?? null,
          chapter_title_snapshot: chapterTitle,
          paragraph_pid: null,
          note: input.note ?? '',
          created_by: authorId
        })
      );
      await this.audit?.record(
        authorId,
        'plot_foreshadow_create',
        'plot_foreshadow',
        saved.id,
        { work_id: workId, foreshadow_id: saved.id, title: saved.title, importance: saved.importance },
        workId,
        manager
      );
      const view = await this.buildView(manager, workId);
      return { foreshadow: this.toForeshadow(saved, view), event: this.toEvent(event) };
    });
  }

  /** 修改标题/摘要/重要度/计划回收章；不改状态 */
  async patch(
    workId: string,
    authorId: string,
    foreshadowId: string,
    input: ForeshadowPatchRequest
  ): Promise<Foreshadow> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const entity = await this.assertForeshadowInWork(manager, workId, foreshadowId);
      if (input.expected_payoff_chapter_id) {
        await this.assertChapterInWork(manager, workId, input.expected_payoff_chapter_id);
      }
      if (input.title !== undefined) entity.title = input.title;
      if (input.summary !== undefined) entity.summary = input.summary;
      if (input.importance !== undefined) entity.importance = input.importance;
      if (input.expected_payoff_chapter_id !== undefined) {
        entity.expected_payoff_chapter_id = input.expected_payoff_chapter_id;
      }
      entity.version += 1;
      entity.updated_at = new Date();
      const saved = await manager.getRepository(PlotForeshadowEntity).save(entity);
      await this.audit?.record(
        authorId,
        'plot_foreshadow_patch',
        'plot_foreshadow',
        saved.id,
        { work_id: workId, foreshadow_id: saved.id, importance: saved.importance },
        workId,
        manager
      );
      return this.toForeshadow(saved, await this.buildView(manager, workId));
    });
  }

  /** 追加强化 / 回收 / 放弃事件；终态不被 reinforced 覆盖 */
  async addEvent(
    workId: string,
    authorId: string,
    foreshadowId: string,
    input: ForeshadowEventCreateRequest
  ): Promise<ForeshadowMutationResponse> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const entity = await this.assertForeshadowInWork(manager, workId, foreshadowId);
      let chapterTitle = input.chapter_title_snapshot ?? '';
      if (input.chapter_id) {
        const chapter = await this.assertChapterInWork(manager, workId, input.chapter_id);
        chapterTitle = chapter.title;
      }
      const eventRepository = manager.getRepository(PlotForeshadowEventEntity);
      const event = await eventRepository.save(
        eventRepository.create({
          id: crypto.randomUUID(),
          work_id: workId,
          foreshadow_id: entity.id,
          kind: input.kind,
          chapter_id: input.chapter_id ?? null,
          chapter_title_snapshot: chapterTitle,
          paragraph_pid: input.paragraph_pid ?? null,
          note: input.note ?? '',
          created_by: authorId
        })
      );
      // 终态（paid_off / abandoned）不被后续强化回退
      const terminal = (FORESHADOW_TERMINAL_STATUS as readonly string[]).includes(entity.status);
      if (input.kind === 'paid_off') entity.status = 'paid_off';
      else if (input.kind === 'abandoned') entity.status = 'abandoned';
      else if (!terminal) entity.status = 'reinforced';
      entity.version += 1;
      entity.updated_at = new Date();
      const saved = await manager.getRepository(PlotForeshadowEntity).save(entity);
      await this.audit?.record(
        authorId,
        'plot_foreshadow_event_create',
        'plot_foreshadow',
        saved.id,
        { work_id: workId, foreshadow_id: saved.id, kind: event.kind, status: saved.status },
        workId,
        manager
      );
      const view = await this.buildView(manager, workId);
      return { foreshadow: this.toForeshadow(saved, view), event: this.toEvent(event) };
    });
  }

  /** 删除：仅 abandoned 可删，否则 409 */
  async remove(workId: string, authorId: string, foreshadowId: string): Promise<{ deleted: boolean }> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const entity = await this.assertForeshadowInWork(manager, workId, foreshadowId);
      if (entity.status !== 'abandoned') {
        throw new ConflictException({
          code: FORESHADOW_NOT_ABANDONED,
          message: '只允许删除已放弃的伏笔'
        });
      }
      await manager.getRepository(PlotForeshadowEntity).remove(entity);
      await this.audit?.record(
        authorId,
        'plot_foreshadow_delete',
        'plot_foreshadow',
        foreshadowId,
        { work_id: workId, foreshadow_id: foreshadowId },
        workId,
        manager
      );
      return { deleted: true };
    });
  }

  /** 事件列表（时间升序） */
  async listEvents(workId: string, authorId: string, foreshadowId: string): Promise<ForeshadowEvent[]> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      await this.assertForeshadowInWork(manager, workId, foreshadowId);
      const rows = await manager.getRepository(PlotForeshadowEventEntity).find({
        where: { foreshadow_id: foreshadowId, work_id: workId },
        order: { created_at: 'ASC' }
      });
      return rows.map((row) => this.toEvent(row));
    });
  }
}
