import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  characterMemoryQuerySchema,
  type CharacterMemoryQuery,
  type MemoryEvent
} from '@storyforge/contracts';
import { CharacterEntity } from '../database/character.entity';
import { CharacterMemoryEventEntity } from '../database/character-memory-event.entity';
import { WorkEntity } from '../database/work.entity';

// RA-2 T03 检索服务（设计见 docs/02-技术与架构/角色记忆载体技术方案.md §4.1）
// - 强制 work_id + character_id 命名空间；跨作品/非本人作品 → 404
// - 默认最近 20 条、上限 50；关键词最多 2 个词（契约校验）
// - 用全文索引 GIN(to_tsvector('simple', summary))，避免 LIKE '%...%' 全表扫（技术方案 §4.1）
// - 排除软删除行（append-only，deleted_at IS NULL）
// - 分页稳定：ORDER BY created_at DESC, id DESC（同刻按 id 兜底，避免翻页漂移）

function toEvent(entity: CharacterMemoryEventEntity): MemoryEvent {
  return {
    id: entity.id,
    work_id: entity.work_id,
    character_id: entity.character_id,
    chapter_id: entity.chapter_id,
    event_type: entity.event_type as MemoryEvent['event_type'],
    summary: entity.summary,
    source: entity.source as MemoryEvent['source'],
    source_ref: entity.source_ref,
    occurred_at: entity.occurred_at ? entity.occurred_at.toISOString() : null,
    created_at: entity.created_at.toISOString(),
    created_by: entity.created_by,
    deleted_at: entity.deleted_at ? entity.deleted_at.toISOString() : null
  };
}

@Injectable()
export class CharacterMemoryQueryService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  /**
   * 检索记忆事件。契约校验失败（limit 超 50 / 关键词超 2 词）→ 400；
   * 作品非本人或角色不属该作品 → 404。
   * 返回按 created_at DESC（同刻 id DESC）排序，不含软删除行。
   */
  async search(
    authorId: string,
    workId: string,
    characterId: string,
    rawQuery: Partial<CharacterMemoryQuery>
  ): Promise<MemoryEvent[]> {
    let query: CharacterMemoryQuery;
    try {
      query = characterMemoryQuerySchema.parse({ ...rawQuery });
    } catch {
      throw new BadRequestException({
        code: 'CHARACTER_MEMORY_QUERY_INVALID',
        message: '检索参数不合法：limit 需在 1–50，关键词最多 2 个词'
      });
    }

    const builder = this.dataSource
      .getRepository(CharacterMemoryEventEntity)
      .createQueryBuilder('mem')
      .where('mem.work_id = :workId', { workId })
      .andWhere('mem.character_id = :characterId', { characterId })
      .andWhere('mem.deleted_at IS NULL')
      .orderBy('mem.created_at', 'DESC')
      .addOrderBy('mem.id', 'DESC')
      .limit(query.limit);

    if (query.chapter_id) {
      builder.andWhere('mem.chapter_id = :chapterId', { chapterId: query.chapter_id });
    }
    if (query.event_type) {
      builder.andWhere('mem.event_type = :eventType', { eventType: query.event_type });
    }
    if (query.q?.trim()) {
      // 与迁移全文索引同表达式，命中 GIN 索引；simple 分词按词匹配，不用 LIKE
      builder.andWhere(`to_tsvector('simple', mem.summary) @@ plainto_tsquery('simple', :q)`, {
        q: query.q.trim()
      });
    }

    // 归属校验：作品属作者 + 角色在作品内。校验失败直接 404，不返回任何行。
    await this.assertOwnedWork(authorId, workId);
    await this.assertCharacterInWork(workId, characterId);

    const events = await builder.getMany();
    return events.map(toEvent);
  }

  private async assertOwnedWork(authorId: string, workId: string): Promise<void> {
    const work = await this.dataSource
      .getRepository(WorkEntity)
      .findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  private async assertCharacterInWork(workId: string, characterId: string): Promise<void> {
    const character = await this.dataSource
      .getRepository(CharacterEntity)
      .findOneBy({ id: characterId, work_id: workId });
    if (!character) throw new NotFoundException('角色不存在或不属于该作品');
  }
}
