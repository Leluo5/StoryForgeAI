import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { DataSource } from 'typeorm';
import {
  appendCharacterMemoryEventSchema,
  type AppendCharacterMemoryEvent,
  type CharacterMemoryEventType,
  type CharacterMemorySource,
  type MemoryEvent
} from '@storyforge/contracts';
import { CharacterEntity } from '../database/character.entity';
import { CharacterMemoryEventEntity } from '../database/character-memory-event.entity';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from '../revision/audit.service';

// RA-2 T02 写入服务（设计见 docs/02-技术与架构/角色记忆载体技术方案.md §三）
// - 只接受 author_confirmed / import：生成内容、AI 候选、推衍结果不得直接写记忆（不自动吸收）
// - append-only：不更新 summary；修订用新事件 + 软删除旧事件（deleted_at）
// - 同章同角色同摘要重复写入返回 409
// - 单条摘要 ≤200 字（契约已校验），超长拒绝并提示拆分
// - 写操作记 audit_logs 审计事件 memory_appended / memory_deleted（可回答「谁在何时写了哪条记忆」）
// - 校验作品与角色归属；跨作品 404

// 追加事件的真实入参：character_id 由路径参数提供（契约 schema 含该字段，此处剔除），
// source 缺省 author_confirmed（技术方案 §三），故此处为可选。
export interface AppendMemoryInput {
  chapter_id?: string | null;
  event_type: CharacterMemoryEventType;
  summary: string;
  source?: CharacterMemorySource;
  source_ref?: string | null;
  occurred_at?: string | null;
}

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
export class CharacterMemoryService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  /**
   * 追加记忆事件。契约校验失败（超长摘要 / 非法 source / 缺字段）→ 400；
   * 同章同角色同摘要 → 409；作品或角色不属本作者 → 404。
   * 写库与审计同事务，失败整体回滚。
   */
  async append(
    authorId: string,
    workId: string,
    characterId: string,
    input: AppendMemoryInput
  ): Promise<MemoryEvent> {
    let parsed: AppendCharacterMemoryEvent;
    try {
      // character_id 是路由路径参数（POST /works/:workId/characters/:characterId/memories），
      // 契约 schema 把它作为必填字段，这里注入后再校验，避免重复传参。
      parsed = appendCharacterMemoryEventSchema.parse({ ...input, character_id: characterId });
    } catch {
      throw new BadRequestException({
        code: 'CHARACTER_MEMORY_INVALID',
        message: '记忆事件参数不合法：单条摘要需 ≤200 字且非空，来源仅 author_confirmed/import；超长请拆分'
      });
    }

    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      await this.assertCharacterInWork(manager, workId, characterId);

      const repository = manager.getRepository(CharacterMemoryEventEntity);
      const duplicate = await repository
        .createQueryBuilder('mem')
        .where('mem.work_id = :workId', { workId })
        .andWhere('mem.character_id = :characterId', { characterId })
        .andWhere('mem.chapter_id IS NOT DISTINCT FROM :chapterId', { chapterId: parsed.chapter_id ?? null })
        .andWhere('mem.summary = :summary', { summary: parsed.summary })
        .andWhere('mem.deleted_at IS NULL')
        .getOne();
      if (duplicate) {
        throw new ConflictException({
          code: 'CHARACTER_MEMORY_DUPLICATE',
          message: '同一章节同一角色同一摘要的记忆已存在，请勿重复写入'
        });
      }

      const entity = repository.create({
        id: randomUUID(),
        work_id: workId,
        character_id: characterId,
        chapter_id: parsed.chapter_id ?? null,
        event_type: parsed.event_type,
        summary: parsed.summary,
        source: parsed.source,
        source_ref: parsed.source_ref ?? null,
        occurred_at: parsed.occurred_at ? new Date(parsed.occurred_at) : null,
        created_by: authorId,
        deleted_at: null
      });
      const saved = await repository.save(entity);

      await this.audit.record(
        authorId,
        'memory_appended',
        'character_memory_event',
        saved.id,
        {
          character_id: characterId,
          event_type: saved.event_type,
          summary_length: saved.summary.length,
          source: saved.source
        },
        workId,
        manager
      );

      return toEvent(saved);
    });
  }

  /**
   * 软删除：写 deleted_at，不物理删（append-only）。
   * 事件不存在、已软删除、或不属于本作品角色 → 404。
   */
  async softDelete(
    authorId: string,
    workId: string,
    characterId: string,
    eventId: string
  ): Promise<MemoryEvent> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      await this.assertCharacterInWork(manager, workId, characterId);

      const repository = manager.getRepository(CharacterMemoryEventEntity);
      const entity = await repository.findOneBy({
        id: eventId,
        work_id: workId,
        character_id: characterId
      });
      if (!entity || entity.deleted_at) {
        throw new NotFoundException('记忆事件不存在或已删除');
      }

      entity.deleted_at = new Date();
      const saved = await repository.save(entity);

      await this.audit.record(
        authorId,
        'memory_deleted',
        'character_memory_event',
        saved.id,
        { character_id: characterId, event_type: saved.event_type },
        workId,
        manager
      );

      return toEvent(saved);
    });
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
