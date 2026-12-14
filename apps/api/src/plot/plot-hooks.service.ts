import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource } from 'typeorm';
import type {
  ChapterHook,
  ChapterHookCheckupIssue,
  ChapterHookCheckupSummary,
  ChapterHookCreateRequest,
  ChapterHookListQuery,
  ChapterHookPatchRequest
} from '@storyforge/contracts';
import { CHAPTER_HOOK_SLOT_MAX } from '@storyforge/contracts';
import { ChapterEntity } from '../database/chapter.entity';
import { ChapterHookEntity } from '../database/chapter-hook.entity';
import { VolumeEntity } from '../database/volume.entity';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from '../revision/audit.service';
import { buildChapterOrder } from './chapter-order';
import { buildChapterHookCheckupSummary, runChapterHookCheckup } from './plot-hooks-checkup';

// M3c-6 T02 章末钩子服务（设计 §五 核心逻辑 / §四.2 API）。
// - work_id 由 chapter 反查写入（T01 遗留风险：work_id 无 FK，不信任客户端传入）
// - 槽位服务端分配最小空闲槽位，UNIQUE (chapter_id, slot) 库层兜底（H-02 / H-12）
// - 状态机设计 §5.1：planned→planted→paid、planned/planted→dropped、paid/dropped→planted(需 confirm)
// - 回收章节必须同作品（H-03），且回收章须在埋设章之后（设计 §5.2 HK-05 业务规则）
// - 保存钩子不更新 chapters.version / content_hash（§1.2 不改正文）

function toChapterHook(entity: ChapterHookEntity): ChapterHook {
  return {
    id: entity.id,
    chapter_id: entity.chapter_id,
    slot: entity.slot,
    hook_type: entity.hook_type as ChapterHook['hook_type'],
    strength: entity.strength,
    status: entity.status as ChapterHook['status'],
    payoff_chapter_id: entity.payoff_chapter_id,
    note: entity.note,
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString()
  };
}

@Injectable()
export class PlotHooksService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  private async assertOwnedWork(manager: EntityManager, authorId: string, workId: string): Promise<WorkEntity> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
    return work;
  }

  /** 章节必须存在且属于该作品；返回 chapter（含 work_id 反查） */
  private async assertChapterInWork(
    manager: EntityManager,
    workId: string,
    chapterId: string
  ): Promise<ChapterEntity> {
    const chapter = await manager.getRepository(ChapterEntity).findOneBy({ id: chapterId });
    if (!chapter || chapter.work_id !== workId) throw new NotFoundException('章节不存在');
    return chapter;
  }

  /** 回收章节必须存在且同作品；跨作品返回 404（H-03） */
  private async assertPayoffChapterInWork(
    manager: EntityManager,
    workId: string,
    payoffChapterId: string
  ): Promise<void> {
    const chapter = await manager.getRepository(ChapterEntity).findOneBy({ id: payoffChapterId });
    if (!chapter || chapter.work_id !== workId) throw new NotFoundException('回收章节不存在');
  }

  /** 最小空闲槽位：1–3；已满返回 null（服务端分配，冲突返回 409 CHAPTER_HOOK_LIMIT） */
  private async nextFreeSlot(manager: EntityManager, chapterId: string): Promise<number | null> {
    const rows = await manager
      .getRepository(ChapterHookEntity)
      .createQueryBuilder('hook')
      .select('hook.slot', 'slot')
      .where('hook.chapter_id = :chapterId', { chapterId })
      .getRawMany<{ slot: number }>();
    const used = new Set(rows.map((row) => Number(row.slot)));
    for (let slot = 1; slot <= 3; slot += 1) {
      if (!used.has(slot)) return slot;
    }
    return null;
  }

  /** 读取本章钩子列表（GET /works/:workId/chapters/:chapterId/hooks） */
  async listByChapter(authorId: string, workId: string, chapterId: string): Promise<ChapterHook[]> {
    await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      await this.assertChapterInWork(manager, workId, chapterId);
    });
    const rows = await this.dataSource
      .getRepository(ChapterHookEntity)
      .find({ where: { chapter_id: chapterId }, order: { slot: 'ASC' } });
    return rows.map(toChapterHook);
  }

  /** 新建钩子（POST /works/:workId/chapters/:chapterId/hooks） */
  async create(
    authorId: string,
    workId: string,
    chapterId: string,
    input: ChapterHookCreateRequest
  ): Promise<ChapterHook> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const chapter = await this.assertChapterInWork(manager, workId, chapterId);

      // 回收章节校验（H-03）：必须同作品；回收章不得早于埋设章（设计 §5.2 业务规则）
      if (input.payoff_chapter_id) {
        await this.assertPayoffChapterInWork(manager, workId, input.payoff_chapter_id);
      }

      const slot = await this.nextFreeSlot(manager, chapterId);
      if (slot === null) {
        throw new ConflictException({ code: 'CHAPTER_HOOK_LIMIT', message: '本章钩子已达上限 3 个' });
      }

      const repository = manager.getRepository(ChapterHookEntity);
      const entity = repository.create({
        id: randomUUID(),
        work_id: chapter.work_id, // T01 遗留风险：从 chapter 反查，不信任客户端
        chapter_id: chapterId,
        slot,
        hook_type: input.hook_type,
        strength: input.strength,
        status: 'planned',
        payoff_chapter_id: input.payoff_chapter_id ?? null,
        note: input.note ?? '',
        created_by: authorId
      });
      const saved = await repository.save(entity);
      await this.audit.record(
        authorId,
        'chapter_hook_create',
        'chapter_hook',
        saved.id,
        { work_id: workId, chapter_id: chapterId, hook_id: saved.id, slot, status: saved.status },
        workId,
        manager
      );
      return toChapterHook(saved);
    });
  }

  /** 修改钩子（PATCH .../hooks/:hookId）：类型/强度/状态/回收章节/备注；状态机见设计 §5.1 */
  async patch(
    authorId: string,
    workId: string,
    chapterId: string,
    hookId: string,
    input: ChapterHookPatchRequest
  ): Promise<ChapterHook> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      await this.assertChapterInWork(manager, workId, chapterId);
      const repository = manager.getRepository(ChapterHookEntity);
      const hook = await repository.findOneBy({ id: hookId, chapter_id: chapterId });
      if (!hook) throw new NotFoundException('钩子不存在');

      // 状态迁移校验（设计 §5.1）
      if (input.status !== undefined && input.status !== hook.status) {
        this.assertTransition(hook.status, input.status, input.confirm === true);
        // planted → paid：必须填 payoff_chapter_id（H-04，先于 CHECK 返回可读错误）
        if (input.status === 'paid') {
          const payoff = input.payoff_chapter_id ?? hook.payoff_chapter_id;
          if (!payoff) {
            throw new BadRequestException({
              code: 'CHAPTER_HOOK_PAYOFF_REQUIRED',
              message: '标记已回收必须指定回收章节'
            });
          }
        }
      }

      // 回收章节校验：必须同作品（H-03）；回收章不得早于埋设章（设计 §5.2）
      if (input.payoff_chapter_id !== undefined && input.payoff_chapter_id !== null) {
        await this.assertPayoffChapterInWork(manager, workId, input.payoff_chapter_id);
        const payoffOrder = await this.relativePayoffValid(manager, workId, chapterId, input.payoff_chapter_id);
        if (!payoffOrder) {
          throw new BadRequestException({
            code: 'CHAPTER_HOOK_PAYOFF_BEFORE_PLANT',
            message: '回收章节位置早于埋设章节'
          });
        }
      }

      const previousStatus = hook.status;
      if (input.hook_type !== undefined) hook.hook_type = input.hook_type;
      if (input.strength !== undefined) hook.strength = input.strength;
      if (input.status !== undefined) hook.status = input.status;
      if (input.payoff_chapter_id !== undefined) hook.payoff_chapter_id = input.payoff_chapter_id;
      if (input.note !== undefined) hook.note = input.note;
      hook.updated_at = new Date();

      const saved = await repository.save(hook);
      await this.audit.record(
        authorId,
        'chapter_hook_update',
        'chapter_hook',
        saved.id,
        {
          work_id: workId,
          chapter_id: chapterId,
          hook_id: saved.id,
          action: input.status !== undefined ? 'transition' : 'edit',
          from_status: previousStatus,
          to_status: saved.status
        },
        workId,
        manager
      );
      return toChapterHook(saved);
    });
  }

  /** 删除钩子（DELETE .../hooks/:hookId），硬删 + 审计（设计 §4.2） */
  async remove(authorId: string, workId: string, chapterId: string, hookId: string): Promise<{ deleted: boolean }> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      await this.assertChapterInWork(manager, workId, chapterId);
      const repository = manager.getRepository(ChapterHookEntity);
      const hook = await repository.findOneBy({ id: hookId, chapter_id: chapterId });
      if (!hook) throw new NotFoundException('钩子不存在');
      await repository.remove(hook);
      await this.audit.record(
        authorId,
        'chapter_hook_delete',
        'chapter_hook',
        hookId,
        { work_id: workId, chapter_id: chapterId, hook_id: hookId, status: hook.status },
        workId,
        manager
      );
      return { deleted: true };
    });
  }

  /** 作品级列表（GET /works/:workId/hooks），支持 status / type / strength 过滤 */
  async listByWork(authorId: string, workId: string, query: ChapterHookListQuery): Promise<ChapterHook[]> {
    await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
    });
    const qb = this.dataSource.getRepository(ChapterHookEntity).createQueryBuilder('hook');
    qb.where('hook.work_id = :workId', { workId });
    if (query.status) qb.andWhere('hook.status = :status', { status: query.status });
    if (query.type) qb.andWhere('hook.hook_type = :type', { type: query.type });
    if (query.strength !== undefined) qb.andWhere('hook.strength = :strength', { strength: query.strength });
    const rows = await qb.orderBy('hook.created_at', 'ASC').getMany();
    return rows.map(toChapterHook);
  }

  /** 节奏与回收体检（GET /works/:workId/hooks/checkup），只读（设计 §5.2） */
  async checkup(
    authorId: string,
    workId: string
  ): Promise<{ issues: ChapterHookCheckupIssue[]; summary: ChapterHookCheckupSummary }> {
    const { issues } = await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const [volumeRows, chapterRows, hookRows] = await Promise.all([
        manager.getRepository(VolumeEntity).find({ where: { work_id: workId } }),
        manager.getRepository(ChapterEntity).find({ where: { work_id: workId } }),
        manager.getRepository(ChapterHookEntity).find({ where: { work_id: workId } })
      ]);
      const order = buildChapterOrder(
        volumeRows.map((v) => ({ id: v.id, position: v.position })),
        chapterRows.map((c) => ({ id: c.id, volume_id: c.volume_id, position: c.position }))
      );
      const issues = runChapterHookCheckup({
        order,
        chapters: chapterRows.map((c) => c.id),
        hooks: hookRows.map((h) => ({
          id: h.id,
          chapter_id: h.chapter_id,
          slot: h.slot,
          strength: h.strength,
          status: h.status,
          payoff_chapter_id: h.payoff_chapter_id
        }))
      });
      return { issues };
    });
    return { issues, summary: buildChapterHookCheckupSummary(issues) };
  }

  /**
   * 状态机（设计 §5.1）：
   *   planned → planted / dropped
   *   planted → paid / dropped
   *   paid / dropped → planted（需 confirm）
   *   其余 → 409 CHAPTER_HOOK_INVALID_TRANSITION
   */
  private assertTransition(from: string, to: string, confirm: boolean): void {
    const allowed =
      (from === 'planned' && (to === 'planted' || to === 'dropped')) ||
      (from === 'planted' && (to === 'paid' || to === 'dropped')) ||
      ((from === 'paid' || from === 'dropped') && to === 'planted');
    if (!allowed) {
      throw new ConflictException({
        code: 'CHAPTER_HOOK_INVALID_TRANSITION',
        message: `非法状态迁移：${from} → ${to}`
      });
    }
    if ((from === 'paid' || from === 'dropped') && to === 'planted' && !confirm) {
      throw new ConflictException({
        code: 'CHAPTER_HOOK_CONFIRM_REQUIRED',
        message: '重新打开已回收/已放弃的钩子需要 confirm=true'
      });
    }
  }

  /** 回收章是否在埋设章之后（用卷序+章序，缺章序不猜 → 返回 false 即不允许） */
  private async relativePayoffValid(
    manager: EntityManager,
    workId: string,
    plantChapterId: string,
    payoffChapterId: string
  ): Promise<boolean> {
    const [volumes, chapters] = await Promise.all([
      manager.getRepository(VolumeEntity).find({ where: { work_id: workId } }),
      manager.getRepository(ChapterEntity).find({ where: { work_id: workId } })
    ]);
    const order = buildChapterOrder(
      volumes.map((v) => ({ id: v.id, position: v.position })),
      chapters.map((c) => ({ id: c.id, volume_id: c.volume_id, position: c.position }))
    );
    const plant = order.get(plantChapterId);
    const payoff = order.get(payoffChapterId);
    if (plant === undefined || payoff === undefined) return false;
    return payoff >= plant;
  }
}
