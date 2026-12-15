// M3c-6 T06 读者信息差地图 —— 服务层（矩阵 / 体检，设计 §4.3 / §5.2 / §6.2）。
// 只做计算编排，不含 HTTP 端点（T07 接口层）；注入 DataSource 复用章序工具。
// - getMatrix：按目标章截断事件重放，返回读者与各角色的知识状态（§4.3）
// - checkup：全事实体检，F-01–F-05（§6.2），支持 fact_id 过滤
// 不更新 chapters.version / content_hash（§1.2 不改正文），本服务只读。

import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource } from 'typeorm';
import type {
  PlotFactCheckupResponse,
  PlotFactMatrix,
  PlotFactMatrixCharacter
} from '@storyforge/contracts';
import { WorkEntity } from '../database/work.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { VolumeEntity } from '../database/volume.entity';
import { PlotFactEntity } from '../database/plot-fact.entity';
import { PlotFactEventEntity } from '../database/plot-fact-event.entity';
import { buildChapterOrder } from './chapter-order';
import { buildFactEventOrder, deriveKnowledgeState, readerKnows, type ReplayEvent } from './plot-facts-replay';
import { buildFactCheckupSummary, runFactCheckup, type FactCheckupFact } from './plot-facts-checkup';

@Injectable()
export class PlotFactsService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  /** 作品必须存在且属于作者；返回 work_id 校验后的作品（不存在 404） */
  private async assertOwnedWork(
    manager: EntityManager,
    authorId: string,
    workId: string
  ): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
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
}
