// M3c-6 T06/T07 读者信息差地图 —— 服务层（事实/事件/矩阵/地图/体检，设计 §4.1–§4.3 / §5.2 / §6.2）。
// 只做数据编排与业务规则，不含 HTTP 端点（T07 接口层）；注入 DataSource 复用章序工具。
// - list / getById / create / patch / archive：事实登记册（§4.1），上限 50（§6.3）
// - listEvents / addEvent / removeEvent：知情事件（§4.2），章节/角色必须同作品（§八 I-08）
// - getMatrix：按目标章截断事件重放，返回读者与各角色的知识状态（§4.3）
// - checkup：全事实体检，F-01–F-05（§6.2），支持 fact_id 过滤
// - overview：地图数据（§5.1 地图 schema），reader_learn_chapter_id / known_character_ids / issue_codes
// 不更新 chapters.version / content_hash（§1.2 不改正文）；写操作写审计（§八），不记 summary/note 全文。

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
  PlotFact,
  PlotFactCheckupResponse,
  PlotFactCreateRequest,
  PlotFactEvent,
  PlotFactEventCreateRequest,
  PlotFactListQuery,
  PlotFactMatrix,
  PlotFactMatrixCharacter,
  PlotFactOverview,
  PlotFactPatchRequest
} from '@storyforge/contracts';
import { PLOT_FACT_LIMIT } from '@storyforge/contracts';
import { WorkEntity } from '../database/work.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { VolumeEntity } from '../database/volume.entity';
import { CharacterEntity } from '../database/character.entity';
import { PlotFactEntity } from '../database/plot-fact.entity';
import { PlotFactEventEntity } from '../database/plot-fact-event.entity';
import { AuditService } from '../revision/audit.service';
import { buildChapterOrder } from './chapter-order';
import { buildFactEventOrder, deriveKnowledgeState, readerKnows, type ReplayEvent } from './plot-facts-replay';
import { buildFactCheckupSummary, runFactCheckup, type FactCheckupFact } from './plot-facts-checkup';

export const PLOT_FACT_ARCHIVED = 'PLOT_FACT_ARCHIVED';

/** 事实实体 → 契约响应（status 为 string，按契约枚举转换） */
function toPlotFact(entity: PlotFactEntity): PlotFact {
  return {
    id: entity.id,
    title: entity.title,
    summary: entity.summary,
    planned_reveal_chapter_id: entity.planned_reveal_chapter_id,
    status: entity.status as PlotFact['status'],
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString()
  };
}

/** 事件实体 → 契约响应 */
function toPlotFactEvent(entity: PlotFactEventEntity): PlotFactEvent {
  return {
    id: entity.id,
    fact_id: entity.fact_id,
    chapter_id: entity.chapter_id,
    character_id: entity.character_id,
    event_type: entity.event_type as PlotFactEvent['event_type'],
    note: entity.note,
    created_at: entity.created_at.toISOString()
  };
}

@Injectable()
export class PlotFactsService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Optional() @Inject(AuditService) private readonly audit?: AuditService
  ) {}

  /** 作品必须存在且属于作者；不存在 404 */
  private async assertOwnedWork(
    manager: EntityManager,
    authorId: string,
    workId: string
  ): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  /** 事实必须存在且属于该作品；不存在 404 */
  private async assertFactInWork(
    manager: EntityManager,
    workId: string,
    factId: string
  ): Promise<PlotFactEntity> {
    const fact = await manager.getRepository(PlotFactEntity).findOneBy({ id: factId, work_id: workId });
    if (!fact) throw new NotFoundException('事实不存在');
    return fact;
  }

  /** 章节必须存在且属于该作品；跨作品 404（I-08） */
  private async assertChapterInWork(
    manager: EntityManager,
    workId: string,
    chapterId: string
  ): Promise<void> {
    const chapter = await manager.getRepository(ChapterEntity).findOneBy({ id: chapterId });
    if (!chapter || chapter.work_id !== workId) throw new NotFoundException('章节不存在');
  }

  /** 角色必须存在且属于该作品；跨作品 404（I-08） */
  private async assertCharacterInWork(
    manager: EntityManager,
    workId: string,
    characterId: string
  ): Promise<void> {
    const character = await manager.getRepository(CharacterEntity).findOneBy({ id: characterId });
    if (!character || character.work_id !== workId) throw new NotFoundException('角色不存在');
  }

  /** 构建作品内章序：卷 position 优先，再章 position（复用 chapter-order 工具） */
  private async buildOrder(manager: EntityManager, workId: string): Promise<Map<string, number>> {
    const [volumes, chapters] = await Promise.all([
      manager.getRepository(VolumeEntity).find({ where: { work_id: workId } }),
      manager
        .getRepository(ChapterEntity)
        .find({ where: { work_id: workId }, order: { volume_id: 'ASC', position: 'ASC' } })
    ]);
    return buildChapterOrder(volumes, chapters);
  }

  /** 查询单作品全部事件，转重放输入（不排序，重放函数内排序） */
  private async loadEvents(manager: EntityManager, workId: string, factId?: string): Promise<ReplayEvent[]> {
    const qb = manager.getRepository(PlotFactEventEntity).createQueryBuilder('e').where('e.work_id = :workId', { workId });
    if (factId) qb.andWhere('e.fact_id = :factId', { factId });
    const events = await qb.getMany();
    return events.map((e) => ({
      id: e.id,
      fact_id: e.fact_id,
      chapter_id: e.chapter_id,
      character_id: e.character_id,
      event_type: e.event_type as ReplayEvent['event_type'],
      created_at: e.created_at
    }));
  }

  /** 角色 id → 名字映射（矩阵展示；未知角色回退 id） */
  private async loadCharacterNames(manager: EntityManager, ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter(Boolean))];
    if (unique.length === 0) return new Map();
    const rows = await manager.query(
      `SELECT id, name FROM characters WHERE id = ANY($1::uuid[])`,
      [unique]
    );
    return new Map((rows as Array<{ id: string; name: string }>).map((r) => [r.id, r.name]));
  }

  /** 单事实的地图数据：读者获知章、知情角色 id、问题标记（F-01–F-05 code） */
  private async buildOverviewForFact(
    manager: EntityManager,
    workId: string,
    fact: PlotFactEntity,
    order: Map<string, number>,
    allEvents: ReplayEvent[]
  ): Promise<PlotFactOverview> {
    const factEvents = allEvents
      .filter((e) => e.fact_id === fact.id)
      .map((e) => ({ ...e }));
    const sorted = buildFactEventOrder(factEvents, order);

    // 读者获知章：最早 reader_learn 的章（按章序）；无则 null
    let readerLearnChapterId: string | null = null;
    let readerOrder: number | null = null;
    for (const event of sorted) {
      if (event.event_type !== 'reader_learn') continue;
      const o = order.get(event.chapter_id);
      if (o === undefined) continue;
      if (readerOrder === null || o < readerOrder) {
        readerOrder = o;
        readerLearnChapterId = event.chapter_id;
      }
    }

    // 知情角色 id：发生过 learn / false_belief 且最终状态为 knows / false_belief 的角色
    const knownIds = new Set<string>();
    for (const event of sorted) {
      if (!event.character_id) continue;
      if (event.event_type === 'character_learn' || event.event_type === 'character_false_belief') {
        knownIds.add(event.character_id);
      }
    }

    // 问题标记：复用体检规则对该事实计算（含全部事件）
    const checkupFacts: FactCheckupFact[] = [{
      id: fact.id,
      status: fact.status as FactCheckupFact['status'],
      planned_reveal_chapter_id: fact.planned_reveal_chapter_id
    }];
    const eventsByFact = new Map<string, ReplayEvent[]>([[fact.id, factEvents]]);
    const issues = runFactCheckup({ facts: checkupFacts, eventsByFact, chapterOrder: order });

    return {
      fact_id: fact.id,
      reader_learn_chapter_id: readerLearnChapterId,
      known_character_ids: [...knownIds],
      issue_codes: issues.map((issue) => issue.code)
    };
  }

  // ───────────────────────── 事实登记册（§4.1） ─────────────────────────

  /** 事实列表：status 过滤（默认 active，I-09）+ q 标题/摘要模糊（§7.1） */
  async list(workId: string, authorId: string, query: PlotFactListQuery): Promise<PlotFact[]> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const qb = manager
        .getRepository(PlotFactEntity)
        .createQueryBuilder('f')
        .where('f.work_id = :workId', { workId });
      // 默认只列 active（I-09 归档不出现在默认列表）；status 显式传 archived 查归档
      qb.andWhere('f.status = :status', { status: query.status ?? 'active' });
      if (query.q) {
        qb.andWhere('(f.title ILIKE :q OR f.summary ILIKE :q)', { q: `%${query.q}%` });
      }
      qb.orderBy('f.created_at', 'DESC');
      const rows = await qb.getMany();
      return rows.map(toPlotFact);
    });
  }

  /** 事实详情；不存在 404 */
  async getById(workId: string, authorId: string, factId: string): Promise<PlotFact> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const fact = await this.assertFactInWork(manager, workId, factId);
      return toPlotFact(fact);
    });
  }

  /** 新建事实：上限 50（事务内 count，并发安全，§6.3 I-15），status 固定 active */
  async create(workId: string, authorId: string, input: PlotFactCreateRequest): Promise<PlotFact> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const activeCount = await manager.getRepository(PlotFactEntity).countBy({
        work_id: workId,
        status: 'active'
      });
      if (activeCount >= PLOT_FACT_LIMIT) {
        throw new ConflictException({
          code: 'PLOT_FACT_LIMIT',
          message: `单作品 active 事实不超过 ${PLOT_FACT_LIMIT} 条`
        });
      }
      if (input.planned_reveal_chapter_id) {
        await this.assertChapterInWork(manager, workId, input.planned_reveal_chapter_id);
      }
      const repository = manager.getRepository(PlotFactEntity);
      const entity = repository.create({
        id: crypto.randomUUID(),
        work_id: workId,
        title: input.title,
        summary: input.summary ?? '',
        planned_reveal_chapter_id: input.planned_reveal_chapter_id ?? null,
        status: 'active',
        created_by: authorId
      });
      const saved = await repository.save(entity);
      await this.audit?.record(
        authorId,
        'plot_fact_create',
        'plot_fact',
        saved.id,
        { work_id: workId, fact_id: saved.id, title: saved.title },
        workId,
        manager
      );
      return toPlotFact(saved);
    });
  }

  /** 修改事实：标题/摘要/计划揭示章节/归档；已归档修改返回 409（§5.2 PATCH 错误） */
  async patch(workId: string, authorId: string, factId: string, input: PlotFactPatchRequest): Promise<PlotFact> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const fact = await this.assertFactInWork(manager, workId, factId);
      if (fact.status === 'archived' && input.status !== 'archived') {
        throw new ConflictException({
          code: PLOT_FACT_ARCHIVED,
          message: '事实已归档，不可修改'
        });
      }
      if (input.planned_reveal_chapter_id) {
        await this.assertChapterInWork(manager, workId, input.planned_reveal_chapter_id);
      }
      const repository = manager.getRepository(PlotFactEntity);
      if (input.title !== undefined) fact.title = input.title;
      if (input.summary !== undefined) fact.summary = input.summary;
      if (input.planned_reveal_chapter_id !== undefined) {
        fact.planned_reveal_chapter_id = input.planned_reveal_chapter_id;
      }
      if (input.status !== undefined) fact.status = input.status;
      fact.updated_at = new Date();
      const saved = await repository.save(fact);
      await this.audit?.record(
        authorId,
        'plot_fact_patch',
        'plot_fact',
        saved.id,
        { work_id: workId, fact_id: saved.id, status: saved.status },
        workId,
        manager
      );
      return toPlotFact(saved);
    });
  }

  /** 归档事实（不物理删除，§5.2 DELETE）；已归档 404 */
  async archive(workId: string, authorId: string, factId: string): Promise<{ archived: boolean }> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const fact = await this.assertFactInWork(manager, workId, factId);
      if (fact.status === 'archived') throw new NotFoundException('事实已归档');
      fact.status = 'archived';
      fact.updated_at = new Date();
      await manager.getRepository(PlotFactEntity).save(fact);
      await this.audit?.record(
        authorId,
        'plot_fact_archive',
        'plot_fact',
        fact.id,
        { work_id: workId, fact_id: fact.id },
        workId,
        manager
      );
      return { archived: true };
    });
  }

  // ───────────────────────── 知情事件（§4.2） ─────────────────────────

  /** 事件列表（按时间升序，§7.2 时间轴）；事实不存在 404 */
  async listEvents(workId: string, authorId: string, factId: string): Promise<PlotFactEvent[]> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      await this.assertFactInWork(manager, workId, factId);
      const rows = await manager.getRepository(PlotFactEventEntity).find({
        where: { fact_id: factId, work_id: workId },
        order: { created_at: 'ASC' }
      });
      return rows.map(toPlotFactEvent);
    });
  }

  /** 本章事件（编辑器「本章信息差」侧栏，设计 §7.3）：章节必须属于本作品（404），按创建时间升序 */
  async listChapterEvents(workId: string, authorId: string, chapterId: string): Promise<PlotFactEvent[]> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      await this.assertChapterInWork(manager, workId, chapterId);
      const rows = await manager.getRepository(PlotFactEventEntity).find({
        where: { work_id: workId, chapter_id: chapterId },
        order: { created_at: 'ASC' }
      });
      return rows.map(toPlotFactEvent);
    });
  }

  /** 追加事件：章节/角色必须同作品（I-08），否则 404 不写入 */
  async addEvent(
    workId: string,
    authorId: string,
    factId: string,
    input: PlotFactEventCreateRequest
  ): Promise<PlotFactEvent> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      await this.assertFactInWork(manager, workId, factId);
      await this.assertChapterInWork(manager, workId, input.chapter_id);
      if (input.character_id) {
        await this.assertCharacterInWork(manager, workId, input.character_id);
      }
      const repository = manager.getRepository(PlotFactEventEntity);
      const entity = repository.create({
        id: crypto.randomUUID(),
        work_id: workId,
        fact_id: factId,
        chapter_id: input.chapter_id,
        character_id: input.character_id ?? null,
        event_type: input.event_type,
        note: input.note ?? '',
        created_by: authorId
      });
      const saved = await repository.save(entity);
      await this.audit?.record(
        authorId,
        'plot_fact_event_create',
        'plot_fact_event',
        saved.id,
        { work_id: workId, fact_id: factId, event_id: saved.id, event_type: saved.event_type },
        workId,
        manager
      );
      return toPlotFactEvent(saved);
    });
  }

  /** 删除事件（不物理删除事实，只删事件，§7.2）；事实/事件不存在 404 */
  async removeEvent(
    workId: string,
    authorId: string,
    factId: string,
    eventId: string
  ): Promise<{ deleted: boolean }> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      await this.assertFactInWork(manager, workId, factId);
      const event = await manager.getRepository(PlotFactEventEntity).findOneBy({
        id: eventId,
        fact_id: factId,
        work_id: workId
      });
      if (!event) throw new NotFoundException('事件不存在');
      await manager.getRepository(PlotFactEventEntity).remove(event);
      await this.audit?.record(
        authorId,
        'plot_fact_event_delete',
        'plot_fact_event',
        event.id,
        { work_id: workId, fact_id: factId, event_id: event.id, event_type: event.event_type },
        workId,
        manager
      );
      return { deleted: true };
    });
  }

  // ───────────────────────── 矩阵 / 地图 / 体检 ─────────────────────────

  /**
   * 知情矩阵（设计 §4.3 / §5.1）：截至 targetChapterId 截断事件，重放读者与角色状态。
   * 作品级：返回该作品每条事实的矩阵（含已归档）；缺章序事件不参与跨章判断。
   */
  async getMatrix(
    workId: string,
    authorId: string,
    targetChapterId: string
  ): Promise<PlotFactMatrix[]> {
    await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
    });
    return this.dataSource.transaction(async (manager) => {
      const order = await this.buildOrder(manager, workId);
      const targetOrder = order.get(targetChapterId);
      if (targetOrder === undefined) throw new NotFoundException('目标章节不存在或无章序');

      // 取单作品全部事实与事件（矩阵按事实逐条回看）
      const facts = await manager.getRepository(PlotFactEntity).find({ where: { work_id: workId } });
      const allEvents = await this.loadEvents(manager, workId);

      const results: PlotFactMatrix[] = [];
      for (const fact of facts) {
        const factEvents = allEvents
          .filter((e) => e.fact_id === fact.id)
          .map((e) => ({ ...e }));
        const sorted = buildFactEventOrder(factEvents, order);
        // 截断到目标章：只保留章序 <= targetOrder 的事件
        const truncated = sorted.filter((e) => {
          const o = order.get(e.chapter_id);
          return o !== undefined && o <= targetOrder;
        });
        const characterIds = [...new Set(truncated.map((e) => e.character_id).filter(Boolean))] as string[];
        const names = await this.loadCharacterNames(manager, characterIds);
        const characters: PlotFactMatrixCharacter[] = [];
        for (const characterId of characterIds) {
          const state = deriveKnowledgeState(truncated, characterId);
          characters.push({
            character_id: characterId,
            name: names.get(characterId) ?? characterId,
            state
          });
        }
        results.push({
          fact_id: fact.id,
          chapter_id: targetChapterId,
          reader_knows: readerKnows(truncated),
          characters
        });
      }
      return results;
    });
  }

  /**
   * 信息差体检（设计 §6.2）：全部事实 F-01–F-05，支持 fact_id 过滤单条。
   * 返回 issues + summary；缺章序事件只上报 F-05，不参与 F-01 / F-02 跨章判断。
   */
  async checkup(workId: string, authorId: string, factId?: string): Promise<PlotFactCheckupResponse> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const order = await this.buildOrder(manager, workId);
      const facts = await manager.getRepository(PlotFactEntity).find({
        where: factId ? { work_id: workId, id: factId } : { work_id: workId }
      });
      if (factId && facts.length === 0) throw new NotFoundException('事实不存在');

      const allEvents = await this.loadEvents(manager, workId, factId);
      const eventsByFact = new Map<string, ReplayEvent[]>();
      for (const event of allEvents) {
        const list = eventsByFact.get(event.fact_id) ?? [];
        list.push(event);
        eventsByFact.set(event.fact_id, list);
      }
      const checkupFacts: FactCheckupFact[] = facts.map((f) => ({
        id: f.id,
        status: f.status as FactCheckupFact['status'],
        planned_reveal_chapter_id: f.planned_reveal_chapter_id
      }));
      const issues = runFactCheckup({ facts: checkupFacts, eventsByFact, chapterOrder: order });
      return { issues, summary: buildFactCheckupSummary(issues) };
    });
  }

  /** 地图数据（设计 §5.1 / I-11）：每条事实一行，含读者获知章、知情角色、问题标记 */
  async overview(workId: string, authorId: string): Promise<PlotFactOverview[]> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const order = await this.buildOrder(manager, workId);
      const facts = await manager.getRepository(PlotFactEntity).find({ where: { work_id: workId } });
      const allEvents = await this.loadEvents(manager, workId);
      const results: PlotFactOverview[] = [];
      for (const fact of facts) {
        results.push(await this.buildOverviewForFact(manager, workId, fact, order, allEvents));
      }
      return results;
    });
  }
}
