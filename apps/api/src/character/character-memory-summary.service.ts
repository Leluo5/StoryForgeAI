import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { EntityManager, DataSource } from 'typeorm';
import type { CharacterMemorySummary } from '@storyforge/contracts';
import { CharacterEntity } from '../database/character.entity';
import { CharacterMemoryEventEntity } from '../database/character-memory-event.entity';
import { CharacterMemorySummaryEntity } from '../database/character-memory-summary.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from '../revision/audit.service';

// RA-2 T04 摘要服务（设计见 docs/02-技术与架构/角色记忆载体技术方案.md §4.2）
// - 抽取式：按章节聚合，取每章首条与末条；不接 LLM（LLM 摘要需作者确认，本任务卡只做抽取式）
// - 章节序号取 chapters.position + 1，前缀「[第 N 章]」；作品级（chapter_id null）单独成段
// - 摘要 ≤500 字（契约），超长截断
// - covered_count 记非软删除事件总数，供注入侧做覆盖偏差 >10% 的重建判定
// - 幂等：摘要与 covered_count 均未变时不递增 version（G2 门禁）
// - 重建失败保留旧摘要：事务回滚，旧行不动
// - 写操作记 audit_logs 审计事件 memory_summary_rebuilt（含 work_id 便于按作品检索）

interface EventRow {
  id: string;
  chapter_id: string | null;
  summary: string;
  created_at: string;
}

@Injectable()
export class CharacterMemorySummaryService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  /**
   * 重建阶段摘要。作品非本人或角色不属该作品 → 404。
   * 同数据重复重建幂等：version 不变；数据变化才递增。
   */
  async rebuild(
    authorId: string,
    workId: string,
    characterId: string
  ): Promise<CharacterMemorySummary> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      await this.assertCharacterInWork(manager, workId, characterId);

      const events = await this.loadActiveEvents(manager, workId, characterId);
      const chapterNos = await this.loadChapterNumbers(manager, events);
      const summary = this.aggregate(events, chapterNos);
      const coveredCount = events.length;

      const repository = manager.getRepository(CharacterMemorySummaryEntity);
      const existing = await repository.findOneBy({ work_id: workId, character_id: characterId });

      const unchanged =
        !!existing && existing.summary === summary && existing.covered_count === coveredCount;
      const nextVersion = unchanged ? existing!.version : (existing?.version ?? 0) + 1;

      await repository.save(
        repository.create({
          work_id: workId,
          character_id: characterId,
          summary,
          covered_count: coveredCount,
          version: nextVersion
        })
      );
      // UpdateDateColumn 在 save 后不保证回读，显式重查该行取 updated_at
      const saved = await repository.findOneByOrFail({ work_id: workId, character_id: characterId });

      await this.audit.record(
        authorId,
        'memory_summary_rebuilt',
        'character_memory_summary',
        characterId,
        {
          character_id: characterId,
          covered_count: coveredCount,
          version: nextVersion,
          rebuilt: !unchanged
        },
        workId,
        manager
      );

      return {
        work_id: workId,
        character_id: characterId,
        summary,
        covered_count: coveredCount,
        version: nextVersion,
        updated_at: saved.updated_at.toISOString()
      };
    });
  }

  /** 加载未软删除事件，按 created_at 升序（同刻 id 升序，与检索服务排序一致）。 */
  private async loadActiveEvents(
    manager: EntityManager,
    workId: string,
    characterId: string
  ): Promise<EventRow[]> {
    const events = await manager
      .createQueryBuilder()
      .select('mem.id', 'id')
      .addSelect('mem.chapter_id', 'chapter_id')
      .addSelect('mem.summary', 'summary')
      .addSelect('mem.created_at', 'created_at')
      .from(CharacterMemoryEventEntity, 'mem')
      .where('mem.work_id = :workId', { workId })
      .andWhere('mem.character_id = :characterId', { characterId })
      .andWhere('mem.deleted_at IS NULL')
      .orderBy('mem.created_at', 'ASC')
      .addOrderBy('mem.id', 'ASC')
      .getRawMany();
    return events as unknown as EventRow[];
  }

  /** 章节序号：chapters.position + 1，与检索展示的「第 N 章」口径一致。 */
  private async loadChapterNumbers(
    manager: EntityManager,
    events: EventRow[]
  ): Promise<Map<string, number>> {
    const chapterIds = [...new Set(events.map((e) => e.chapter_id).filter((id): id is string => !!id))];
    if (chapterIds.length === 0) return new Map();
    const chapters = await manager
      .getRepository(ChapterEntity)
      .createQueryBuilder('ch')
      .select('ch.id', 'id')
      .addSelect('ch.position', 'position')
      .where('ch.id IN (:...ids)', { ids: chapterIds })
      .getRawMany();
    const map = new Map<string, number>();
    for (const row of chapters as unknown as { id: string; position: number }[]) {
      map.set(row.id, row.position + 1);
    }
    return map;
  }

  /** 抽取式聚合：每章首条与末条，章节按序号升序，作品级事件在最前。 */
  private aggregate(events: EventRow[], chapterNos: Map<string, number>): string {
    if (events.length === 0) return '';

    const picked: string[] = [];
    const workLevel = events.filter((e) => e.chapter_id === null);
    for (const e of workLevel) picked.push(e.summary);

    const byChapter = new Map<string, EventRow[]>();
    for (const e of events) {
      if (!e.chapter_id) continue;
      const list = byChapter.get(e.chapter_id) ?? [];
      list.push(e);
      byChapter.set(e.chapter_id, list);
    }
    const orderedChapters = [...byChapter.keys()].sort((a, b) => {
      const na = chapterNos.get(a) ?? 0;
      const nb = chapterNos.get(b) ?? 0;
      return na === nb ? a.localeCompare(b) : na - nb;
    });

    for (const chapterId of orderedChapters) {
      const rows = byChapter.get(chapterId)!;
      const label = `[第 ${chapterNos.get(chapterId) ?? 1} 章] `;
      const first = rows[0]!;
      const last = rows[rows.length - 1]!;
      picked.push(`${label}${first.summary}`);
      if (last.id !== first.id) picked.push(`${label}${last.summary}`);
    }

    // 摘要 ≤500 字（契约 characterMemorySummarySchema），超长截断
    return picked.join('\n').slice(0, 500);
  }

  private async assertOwnedWork(manager: EntityManager, authorId: string, workId: string): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  private async assertCharacterInWork(
    manager: EntityManager,
    workId: string,
    characterId: string
  ): Promise<void> {
    const character = await manager
      .getRepository(CharacterEntity)
      .findOneBy({ id: characterId, work_id: workId });
    if (!character) throw new NotFoundException('角色不存在或不属于该作品');
  }
}
