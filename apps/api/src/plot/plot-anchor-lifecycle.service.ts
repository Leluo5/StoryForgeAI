import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException
} from '@nestjs/common';
import type { EntityManager, QueryDeepPartialEntity } from 'typeorm';
import { DataSource, In } from 'typeorm';
import type {
  BatchPlotAnchorRequest,
  BatchPlotAnchorResponse,
  PlotAnchorEvent,
  PlotAnchorLifecycleItem,
  PlotAnchorLifecycleQuery,
  RebindPlotAnchorRequest
} from '@storyforge/contracts';
import { ChapterEntity } from '../database/chapter.entity';
import { PlotAnchorEventEntity } from '../database/plot-anchor-event.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from '../revision/audit.service';
import { PlotHealthService } from './plot-health.service';

/** 章节保存后防抖时间（设计 §5.3：每章一个 job，不跟随按键） */
export const ANCHOR_VALIDATE_DEBOUNCE_MS = 2_000;

export interface AnchorValidationResult {
  chapter_id: string;
  checked: number;
  invalidated: number;
  restored: number;
}

interface AnchorEventInput {
  anchor: PlotNodeTextAnchorEntity;
  action: PlotAnchorEventEntity['action'];
  chapterVersion: number;
  fromPid?: string | null;
  toPid?: string | null;
  reason?: string | null;
  actorId: string;
}

// 与锚点判定同口径：收集块级 pid（空段落也保留）
function collectPids(node: unknown, out = new Set<string>()): Set<string> {
  if (node === null || typeof node !== 'object') return out;
  const record = node as { type?: string; attrs?: { pid?: unknown }; content?: unknown[] };
  if (
    typeof record.attrs?.pid === 'string' &&
    record.type &&
    !['text', 'em', 'strong', 'code', 'link'].includes(record.type)
  ) {
    out.add(record.attrs.pid);
  }
  if (Array.isArray(record.content)) {
    for (const child of record.content) collectPids(child, out);
  }
  return out;
}

/**
 * W25b F4 §2.11 锚点后半程。
 *
 * - 校验：按章读 pid 集合，缺失标 invalid(paragraph_missing) 并写 invalidate 事件；
 *   段落恢复同 pid 自动回 active（写 validate 事件）；手工解除（manual_detach）不自动恢复。
 * - 重挂/解除只改锚点行 + 追加事件，不删行、不动正文。
 * - 章节保存后防抖 2 秒触发；失败只记日志，不回滚保存。
 * - 不变量（TS-10）：锚点行只由 createAnchor 插入；本服务的所有回写都是 UPDATE——
 *   校验路径按读到的 status / invalid_reason 条件更新，用户路径只更新仍存在的行；
 *   不得用 save(anchor) 整实体回写，否则读到之后被硬删的行会被 upsert 复活。
 */
@Injectable()
export class PlotAnchorLifecycleService {
  private readonly timers = new Map<string, NodeJS.Timeout>();

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService,
    @Optional() @Inject(PlotHealthService) private readonly health?: PlotHealthService
  ) {}

  /** 失效/生效锚点列表（带章节与节点标题，避免前端二次查询） */
  async list(
    authorId: string,
    workId: string,
    query: PlotAnchorLifecycleQuery
  ): Promise<PlotAnchorLifecycleItem[]> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const qb = manager.getRepository(PlotNodeTextAnchorEntity).createQueryBuilder('anchor')
      .where('anchor.work_id = :workId', { workId });
    if (query.status) qb.andWhere('anchor.status = :status', { status: query.status });
    if (query.chapterId) qb.andWhere('anchor.chapter_id = :chapterId', { chapterId: query.chapterId });
    const anchors = await qb.orderBy('anchor.chapter_id', 'ASC').addOrderBy('anchor.created_at', 'ASC').getMany();
    return this.mapItems(manager, anchors);
  }

  /** 重挂到同章新段落：更新 pid/excerpt/status，写 rebind 事件；跨章 409 */
  async rebind(
    authorId: string,
    workId: string,
    anchorId: string,
    input: RebindPlotAnchorRequest
  ): Promise<{ anchor: PlotAnchorLifecycleItem; event: PlotAnchorEvent }> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const anchor = await this.requireAnchor(manager, workId, anchorId);
    if (input.chapter_id && input.chapter_id !== anchor.chapter_id) {
      throw new ConflictException({ code: 'PLOT_ANCHOR_CROSS_CHAPTER', message: '不支持跨章重挂' });
    }
    const chapter = await this.requireChapter(manager, workId, anchor.chapter_id);
    const pids = collectPids(chapter.document);
    if (!pids.has(input.paragraph_pid)) {
      throw new UnprocessableEntityException({ code: 'PLOT_ANCHOR_PID_NOT_FOUND' });
    }
    // 同节点同章同段落唯一（uq_pnta）：目标段落已被同节点其它锚点占用时 409
    const occupied = await manager.getRepository(PlotNodeTextAnchorEntity).findOneBy({
      node_id: anchor.node_id,
      chapter_id: anchor.chapter_id,
      paragraph_pid: input.paragraph_pid
    });
    if (occupied && occupied.id !== anchor.id) {
      throw new ConflictException({ code: 'PLOT_ANCHOR_DUPLICATE', message: '该段落已被同一节点关联' });
    }

    const fromPid = anchor.paragraph_pid;
    const patch = {
      paragraph_pid: input.paragraph_pid,
      excerpt: input.excerpt || anchor.excerpt,
      status: 'active' as const,
      invalid_reason: null,
      invalidated_at: null,
      last_verified_at: new Date(),
      verified_chapter_version: chapter.version
    };
    if (!(await this.updateExistingAnchor(manager, anchor, patch))) {
      throw new NotFoundException('关联段落不存在');
    }
    Object.assign(anchor, patch);

    const event = await this.appendEvent(manager, {
      anchor,
      action: 'rebind',
      chapterVersion: chapter.version,
      fromPid,
      toPid: input.paragraph_pid,
      reason: 'manual',
      actorId: authorId
    });
    await this.audit.record(
      authorId,
      'plot_anchor_rebind',
      'plot_text_anchor',
      anchor.id,
      { from_pid: fromPid, to_pid: input.paragraph_pid, chapter_id: anchor.chapter_id },
      workId
    );
    await this.health?.recomputeDerivedStatus(manager, workId, [anchor.node_id]);
    const [item] = await this.mapItems(manager, [anchor]);
    return { anchor: item!, event: this.mapEvent(event) };
  }

  /** 解除关联：保留锚点行与事件，不硬删（避免事件外键悬空） */
  async detach(
    authorId: string,
    workId: string,
    anchorId: string
  ): Promise<{ anchor: PlotAnchorLifecycleItem; event: PlotAnchorEvent }> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const anchor = await this.requireAnchor(manager, workId, anchorId);
    const chapter = await this.requireChapter(manager, workId, anchor.chapter_id);

    if (anchor.status === 'invalid' && anchor.invalid_reason === 'manual_detach') {
      // 幂等：已解除不再重复改行；缺事件时补一条，保证事件链完整
      const [item] = await this.mapItems(manager, [anchor]);
      const lastEvent = await manager.getRepository(PlotAnchorEventEntity).findOne({
        where: { anchor_id: anchor.id, action: 'detach' },
        order: { created_at: 'DESC' }
      });
      if (lastEvent) return { anchor: item!, event: this.mapEvent(lastEvent) };
      const repaired = await this.appendEvent(manager, {
        anchor,
        action: 'detach',
        chapterVersion: chapter.version,
        fromPid: anchor.paragraph_pid,
        toPid: null,
        reason: 'manual_detach',
        actorId: authorId
      });
      return { anchor: item!, event: this.mapEvent(repaired) };
    }
    const patch = {
      status: 'invalid' as const,
      invalid_reason: 'manual_detach',
      invalidated_at: new Date(),
      last_verified_at: new Date(),
      verified_chapter_version: chapter.version
    };
    if (!(await this.updateExistingAnchor(manager, anchor, patch))) {
      throw new NotFoundException('关联段落不存在');
    }
    Object.assign(anchor, patch);

    const event = await this.appendEvent(manager, {
      anchor,
      action: 'detach',
      chapterVersion: chapter.version,
      fromPid: anchor.paragraph_pid,
      toPid: null,
      reason: 'manual_detach',
      actorId: authorId
    });
    await this.audit.record(
      authorId,
      'plot_anchor_detach',
      'plot_text_anchor',
      anchor.id,
      { chapter_id: anchor.chapter_id, paragraph_pid: anchor.paragraph_pid },
      workId
    );
    await this.health?.recomputeDerivedStatus(manager, workId, [anchor.node_id]);
    const [item] = await this.mapItems(manager, [anchor]);
    return { anchor: item!, event: this.mapEvent(event) };
  }

  /** 批量重挂/解除：每批 ≤100；单条失败跳过并计入 skipped，不整体回滚 */
  async batch(
    authorId: string,
    workId: string,
    input: BatchPlotAnchorRequest
  ): Promise<BatchPlotAnchorResponse> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const anchors = await manager.getRepository(PlotNodeTextAnchorEntity).find({
      where: { work_id: workId, id: In(input.anchor_ids) }
    });
    const byId = new Map(anchors.map((anchor) => [anchor.id, anchor]));
    const pidCache = new Map<string, Set<string>>();
    const updatedIds: string[] = [];
    let skipped = 0;

    for (const anchorId of input.anchor_ids) {
      const anchor = byId.get(anchorId);
      if (!anchor) {
        skipped++;
        continue;
      }
      if (input.action === 'detach') {
        if (anchor.status === 'invalid' && anchor.invalid_reason === 'manual_detach') {
          skipped++;
          continue;
        }
        const chapter = await this.requireChapter(manager, workId, anchor.chapter_id);
        const patch = {
          status: 'invalid' as const,
          invalid_reason: 'manual_detach',
          invalidated_at: new Date(),
          last_verified_at: new Date(),
          verified_chapter_version: chapter.version
        };
        if (!(await this.updateExistingAnchor(manager, anchor, patch))) {
          skipped++;
          continue;
        }
        Object.assign(anchor, patch);
        await this.appendEvent(manager, {
          anchor,
          action: 'detach',
          chapterVersion: chapter.version,
          fromPid: anchor.paragraph_pid,
          toPid: null,
          reason: 'manual_detach',
          actorId: authorId
        });
        updatedIds.push(anchor.id);
        continue;
      }

      const chapter = await this.requireChapter(manager, workId, anchor.chapter_id);
      let pids = pidCache.get(chapter.id);
      if (!pids) {
        pids = collectPids(chapter.document);
        pidCache.set(chapter.id, pids);
      }
      if (!input.paragraph_pid || !pids.has(input.paragraph_pid)) {
        skipped++;
        continue;
      }
      // 同节点同章同段落唯一：目标已被同节点其它锚点占用时跳过
      const occupied = await manager.getRepository(PlotNodeTextAnchorEntity).findOneBy({
        node_id: anchor.node_id,
        chapter_id: anchor.chapter_id,
        paragraph_pid: input.paragraph_pid
      });
      if (occupied && occupied.id !== anchor.id) {
        skipped++;
        continue;
      }
      const fromPid = anchor.paragraph_pid;
      const patch = {
        paragraph_pid: input.paragraph_pid,
        excerpt: input.excerpt || anchor.excerpt,
        status: 'active' as const,
        invalid_reason: null,
        invalidated_at: null,
        last_verified_at: new Date(),
        verified_chapter_version: chapter.version
      };
      if (!(await this.updateExistingAnchor(manager, anchor, patch))) {
        skipped++;
        continue;
      }
      Object.assign(anchor, patch);
      await this.appendEvent(manager, {
        anchor,
        action: 'rebind',
        chapterVersion: chapter.version,
        fromPid,
        toPid: input.paragraph_pid,
        reason: 'manual',
        actorId: authorId
      });
      updatedIds.push(anchor.id);
    }

    if (updatedIds.length > 0) {
      await this.audit.record(
        authorId,
        'plot_anchor_batch',
        'plot_text_anchor',
        null,
        { action: input.action, anchor_ids: updatedIds, skipped },
        workId
      );
      const nodeIds = Array.from(new Set(anchors.filter((a) => updatedIds.includes(a.id)).map((a) => a.node_id)));
      await this.health?.recomputeDerivedStatus(manager, workId, nodeIds);
    }
    return { updated: updatedIds.length, skipped, anchor_ids: updatedIds };
  }

  /** 校验单章：只处理该章锚点；返回失效/恢复条数 */
  async validateChapter(
    authorId: string,
    workId: string,
    chapterId: string
  ): Promise<AnchorValidationResult> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const chapter = await manager.getRepository(ChapterEntity).findOneBy({ id: chapterId, work_id: workId });
    if (!chapter) throw new NotFoundException('章节不存在');
    return this.applyValidation(manager, authorId, workId, chapter);
  }

  /** 打开节点详情时的惰性校验：按节点所在章节逐章判定 */
  async validateNode(authorId: string, workId: string, nodeId: string): Promise<void> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const anchors = await manager.getRepository(PlotNodeTextAnchorEntity).find({
      where: { work_id: workId, node_id: nodeId }
    });
    const chapterIds = Array.from(new Set(anchors.map((anchor) => anchor.chapter_id)));
    for (const chapterId of chapterIds) {
      const chapter = await manager.getRepository(ChapterEntity).findOneBy({ id: chapterId, work_id: workId });
      if (!chapter) continue;
      await this.applyValidation(manager, authorId, workId, chapter).catch(() => undefined);
    }
  }

  /** 章节保存成功后防抖 2 秒（每章一个 job）；失败只记日志 */
  scheduleChapterValidation(workId: string, chapterId: string, authorId: string): void {
    const key = `${workId}:${chapterId}`;
    const existing = this.timers.get(key);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.timers.delete(key);
      void this.validateChapter(authorId, workId, chapterId).catch(() => undefined);
    }, ANCHOR_VALIDATE_DEBOUNCE_MS);
    // 不阻塞进程退出（测试与脚本场景）
    timer.unref?.();
    this.timers.set(key, timer);
  }

  private async applyValidation(
    manager: EntityManager,
    authorId: string,
    workId: string,
    chapter: ChapterEntity
  ): Promise<AnchorValidationResult> {
    const anchors = await manager.getRepository(PlotNodeTextAnchorEntity).find({
      where: { work_id: workId, chapter_id: chapter.id }
    });
    const pids = collectPids(chapter.document);
    const now = new Date();
    const changedNodes: string[] = [];
    let invalidated = 0;
    let restored = 0;

    for (const anchor of anchors) {
      // 读到时的状态快照：回写只在该行仍是这个状态时生效（TS-10）
      const expected = { status: anchor.status, invalid_reason: anchor.invalid_reason ?? null };
      const exists = pids.has(anchor.paragraph_pid);
      const isManualDetach = anchor.status === 'invalid' && anchor.invalid_reason === 'manual_detach';

      if (!exists && anchor.status === 'active') {
        const patch = {
          status: 'invalid' as const,
          invalid_reason: 'paragraph_missing',
          invalidated_at: now,
          last_verified_at: now,
          verified_chapter_version: chapter.version
        };
        if (!(await this.conditionalUpdateAnchor(manager, anchor, expected, patch))) continue;
        Object.assign(anchor, patch);
        await this.appendEvent(manager, {
          anchor,
          action: 'invalidate',
          chapterVersion: chapter.version,
          fromPid: anchor.paragraph_pid,
          toPid: null,
          reason: 'paragraph_missing',
          actorId: authorId
        });
        changedNodes.push(anchor.node_id);
        invalidated++;
        continue;
      }

      if (exists && anchor.status === 'invalid' && !isManualDetach) {
        const patch = {
          status: 'active' as const,
          invalid_reason: null,
          invalidated_at: null,
          last_verified_at: now,
          verified_chapter_version: chapter.version
        };
        if (!(await this.conditionalUpdateAnchor(manager, anchor, expected, patch))) continue;
        Object.assign(anchor, patch);
        await this.appendEvent(manager, {
          anchor,
          action: 'validate',
          chapterVersion: chapter.version,
          fromPid: anchor.paragraph_pid,
          toPid: anchor.paragraph_pid,
          reason: 'manual',
          actorId: authorId
        });
        changedNodes.push(anchor.node_id);
        restored++;
        continue;
      }

      // 状态不变：仅刷新校验时间与版本（不写事件，避免每次保存刷屏）
      const patch = { last_verified_at: now, verified_chapter_version: chapter.version };
      await this.conditionalUpdateAnchor(manager, anchor, expected, patch);
      Object.assign(anchor, patch);
    }

    if (changedNodes.length > 0) {
      await this.audit.record(
        authorId,
        'plot_anchor_validate',
        'plot_text_anchor',
        null,
        { chapter_id: chapter.id, invalidated, restored },
        workId
      );
      await this.health?.recomputeDerivedStatus(manager, workId, Array.from(new Set(changedNodes)));
    }
    return { chapter_id: chapter.id, checked: anchors.length, invalidated, restored };
  }

  /**
   * 用户路径（重挂 / 解除 / 批量）：只更新仍存在的行，不做状态 CAS——作者的解除 / 重挂意图
   * 应胜过并发的后台校验。读到行之后、回写之前若行已被硬删，返回 false（调用方按 404 或 skipped 处理）。
   */
  private async updateExistingAnchor(
    manager: EntityManager,
    anchor: PlotNodeTextAnchorEntity,
    patch: QueryDeepPartialEntity<PlotNodeTextAnchorEntity>
  ): Promise<boolean> {
    const result = await manager
      .getRepository(PlotNodeTextAnchorEntity)
      .update({ id: anchor.id, work_id: anchor.work_id }, patch);
    return (result.affected ?? 0) > 0;
  }

  /**
   * 校验路径的条件更新（TS-10）：校验读到的是某一时刻的快照，回写时该行必须仍是读到的
   * status / invalid_reason 才生效；行已删除或已被并发改写（手工解除、重挂）则放弃，不写事件。
   * 只 UPDATE，不像 save 那样 upsert 复活已删除的行。
   */
  private async conditionalUpdateAnchor(
    manager: EntityManager,
    anchor: Pick<PlotNodeTextAnchorEntity, 'id' | 'work_id'>,
    expected: Pick<PlotNodeTextAnchorEntity, 'status' | 'invalid_reason'>,
    patch: QueryDeepPartialEntity<PlotNodeTextAnchorEntity>
  ): Promise<boolean> {
    const query = manager
      .getRepository(PlotNodeTextAnchorEntity)
      .createQueryBuilder()
      .update()
      .set(patch)
      .where('id = :id AND work_id = :workId AND status = :status', {
        id: anchor.id,
        workId: anchor.work_id,
        status: expected.status
      });
    if (expected.invalid_reason === null) {
      query.andWhere('invalid_reason IS NULL');
    } else {
      query.andWhere('invalid_reason = :reason', { reason: expected.invalid_reason });
    }
    const result = await query.execute();
    return (result.affected ?? 0) > 0;
  }

  private async appendEvent(
    manager: EntityManager,
    input: AnchorEventInput
  ): Promise<PlotAnchorEventEntity> {
    const repository = manager.getRepository(PlotAnchorEventEntity);
    return repository.save(
      repository.create({
        id: randomUUID(),
        anchor_id: input.anchor.id,
        work_id: input.anchor.work_id,
        action: input.action,
        from_pid: input.fromPid ?? null,
        to_pid: input.toPid ?? null,
        chapter_id: input.anchor.chapter_id,
        chapter_version: input.chapterVersion,
        reason: input.reason ?? null,
        actor_id: input.actorId
      })
    );
  }

  private async mapItems(
    manager: EntityManager,
    anchors: PlotNodeTextAnchorEntity[]
  ): Promise<PlotAnchorLifecycleItem[]> {
    if (anchors.length === 0) return [];
    const chapterIds = Array.from(new Set(anchors.map((anchor) => anchor.chapter_id)));
    const nodeIds = Array.from(new Set(anchors.map((anchor) => anchor.node_id)));
    const chapters = await manager.getRepository(ChapterEntity).find({
      where: { id: In(chapterIds) },
      select: ['id', 'title', 'version']
    });
    const nodes = await manager.getRepository(PlotNodeEntity).find({
      where: { id: In(nodeIds) },
      select: ['id', 'title']
    });
    const chapterMap = new Map(chapters.map((chapter) => [chapter.id, chapter]));
    const nodeMap = new Map(nodes.map((node) => [node.id, node]));
    return anchors.map((anchor) => {
      const chapter = chapterMap.get(anchor.chapter_id);
      return {
        id: anchor.id,
        work_id: anchor.work_id,
        node_id: anchor.node_id,
        node_title: nodeMap.get(anchor.node_id)?.title ?? '',
        chapter_id: anchor.chapter_id,
        chapter_title: chapter?.title ?? '',
        chapter_version: chapter?.version ?? 0,
        paragraph_pid: anchor.paragraph_pid,
        excerpt: anchor.excerpt,
        status: anchor.status,
        invalid_reason: (anchor.invalid_reason as PlotAnchorLifecycleItem['invalid_reason']) ?? null,
        source: anchor.source,
        invalidated_at: anchor.invalidated_at?.toISOString() ?? null,
        last_verified_at: anchor.last_verified_at?.toISOString() ?? null,
        verified_chapter_version: anchor.verified_chapter_version ?? null,
        created_at: anchor.created_at.toISOString()
      };
    });
  }

  private mapEvent(entity: PlotAnchorEventEntity): PlotAnchorEvent {
    return {
      id: entity.id,
      anchor_id: entity.anchor_id,
      work_id: entity.work_id,
      action: entity.action,
      from_pid: entity.from_pid,
      to_pid: entity.to_pid,
      chapter_id: entity.chapter_id,
      chapter_version: entity.chapter_version,
      reason: entity.reason as PlotAnchorEvent['reason'],
      actor_id: entity.actor_id,
      created_at: entity.created_at.toISOString()
    };
  }

  private async assertOwnedWork(manager: EntityManager, authorId: string, workId: string): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  private async requireAnchor(
    manager: EntityManager,
    workId: string,
    anchorId: string
  ): Promise<PlotNodeTextAnchorEntity> {
    const anchor = await manager
      .getRepository(PlotNodeTextAnchorEntity)
      .findOneBy({ id: anchorId, work_id: workId });
    if (!anchor) throw new NotFoundException('关联段落不存在');
    return anchor;
  }

  private async requireChapter(
    manager: EntityManager,
    workId: string,
    chapterId: string
  ): Promise<ChapterEntity> {
    const chapter = await manager.getRepository(ChapterEntity).findOneBy({ id: chapterId, work_id: workId });
    if (!chapter) throw new NotFoundException('章节不存在');
    return chapter;
  }
}
