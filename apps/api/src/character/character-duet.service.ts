import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { createHash, randomUUID } from 'node:crypto';
import type { DataSource, EntityManager } from 'typeorm';
import { In } from 'typeorm';
import type {
  CharacterMemoryInjection,
  CreateDuetTask,
  DuetStatus
} from '@storyforge/contracts';
import { AiTaskEntity } from '../database/ai-task.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { CharacterDuetGroupEntity } from '../database/character-duet-group.entity';
import { CharacterEntity } from '../database/character.entity';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from '../revision/audit.service';
import { CharacterMemoryInjectionService } from './character-memory-injection.service';
import { CharacterProfileCardService } from './character-profile-card.service';
import { CharacterRelationService } from './character-relation.service';

// RA-5 T09 同场任务组与并行运行时（技术方案 §4.2、任务规划 T09、门禁 G5）。
// 首版只做 2 人「对峙（并行独白）」：创建 duet_groups + 每角色一条 ai_tasks。
// - 关联字段一律写 ai_tasks.input_summary（duetGroupId / characterId / graphVersion），
//   ai_tasks 没有 context 列，禁止写 context。
// - 每角色独立注入：记忆（复用 RA-2 resolveForGeneration）、人设压缩卡、当前章节生效关系边；
//   两名角色不共享任何注入结果，结果按 characterId 标注。
// - graph_version 为创建时的图谱快照版本，与两条任务的 input_summary.graphVersion 一致。
// - 执行（并行生成）、失败隔离、合并与重试属 T10；本卡建组后任务保持 queued，不自动写正文。

/** 同场角色上限：首版固定 2（第三人请求 400） */
const DUET_CHARACTER_LIMIT = 2;

export interface DuetRelationRef {
  relation_id: string;
  source_id: string;
  target_id: string;
  label: string;
}

/** 单条同场任务视图：结果按 characterId 标注，注入快照逐角色隔离 */
export interface DuetTaskView {
  id: string;
  character_id: string;
  character_name: string;
  status: string;
  graph_version: string;
  card_version: string | null;
  card_content: string | null;
  memory_event_ids: string[];
  relations: DuetRelationRef[];
  result_revision_set_id: string | null;
  created_at: string;
}

export interface DuetGroupView {
  id: string;
  work_id: string;
  chapter_id: string;
  character_ids: string[];
  status: DuetStatus;
  graph_version: string;
  created_at: string;
  tasks: DuetTaskView[];
}

interface DuetCharacterSnapshot {
  character: CharacterEntity;
  memory: CharacterMemoryInjection;
  card: { card_version: string; content: string } | null;
  relations: DuetRelationRef[];
}

interface TaskRow {
  id: string;
  status: string;
  input_summary: Record<string, unknown> | null;
  result_revision_set_id: string | null;
  created_at: Date | string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

@Injectable()
export class CharacterDuetService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CharacterMemoryInjectionService)
    private readonly memoryInjection: CharacterMemoryInjectionService,
    @Inject(CharacterProfileCardService)
    private readonly cards: CharacterProfileCardService,
    @Inject(CharacterRelationService)
    private readonly relations: CharacterRelationService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  private async assertOwnedWork(
    manager: EntityManager,
    authorId: string,
    workId: string
  ): Promise<void> {
    const work = await manager
      .getRepository(WorkEntity)
      .findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  private async requireChapter(
    manager: EntityManager,
    workId: string,
    chapterId: string
  ): Promise<ChapterEntity> {
    const chapter = await manager
      .getRepository(ChapterEntity)
      .findOneBy({ id: chapterId, work_id: workId });
    if (!chapter) throw new NotFoundException('章节不存在或不属于该作品');
    return chapter;
  }

  /** 按请求顺序返回两名角色；缺失 / 跨作品 → 404，归档 / 合并 → 409 */
  private async requireCharacters(
    manager: EntityManager,
    workId: string,
    characterIds: string[]
  ): Promise<CharacterEntity[]> {
    const found = await manager.getRepository(CharacterEntity).find({
      where: { work_id: workId, id: In(characterIds) }
    });
    if (found.length !== DUET_CHARACTER_LIMIT) {
      throw new NotFoundException({
        code: 'DUET_CHARACTER_NOT_FOUND',
        message: '角色不存在或不属于该作品'
      });
    }
    if (found.some((character) => character.status !== 'active')) {
      throw new ConflictException({
        code: 'CHARACTER_NOT_WRITABLE',
        message: '归档/合并角色不可同场'
      });
    }
    const byId = new Map(found.map((character) => [character.id, character]));
    return characterIds.map((id) => byId.get(id)!);
  }

  /**
   * 图谱快照版本：由作品 / 章节（位置 + 正文版本）/ 两名角色（资料版本 + 更新时间）派生。
   * 同一图谱状态下可复现；任一参与方变更即得到新版本，便于合并时判定快照是否过期。
   */
  private buildGraphVersion(
    workId: string,
    chapter: ChapterEntity,
    characters: CharacterEntity[]
  ): string {
    const material = [
      workId,
      chapter.id,
      String(chapter.position),
      String(chapter.version),
      ...characters.map((character) => `${character.id}@${character.version}`),
      ...characters.map((character) => character.updated_at.toISOString())
    ].join('|');
    const digest = createHash('sha256').update(material).digest('hex').slice(0, 16);
    return `duet-v1-${chapter.position}-${digest}`;
  }

  /**
   * 逐角色解析注入快照：记忆命名空间 / 压缩卡 / 当前章节生效关系边。
   * 记忆解析 fail-open（开关关闭或无事件返回空注入）；卡片与关系只读，不做跨角色共享。
   */
  private async resolveSnapshot(
    authorId: string,
    workId: string,
    chapterId: string,
    character: CharacterEntity
  ): Promise<DuetCharacterSnapshot> {
    const [memory, card, relations] = await Promise.all([
      this.memoryInjection.resolveForGeneration(authorId, workId, [character.id]),
      this.cards.getCard(authorId, workId, character.id),
      this.relations.listTemporal(authorId, workId, character.id, chapterId)
    ]);
    return {
      character,
      memory,
      card: card ? { card_version: card.card_version, content: card.content } : null,
      relations: relations.map((relation) => ({
        relation_id: relation.id,
        source_id: relation.source_id,
        target_id: relation.target_id,
        label: relation.label
      }))
    };
  }

  /**
   * 创建 2 人对峙任务组：duet_groups 快照 + 每角色一条 ai_tasks。
   * 第三人 / 同一角色重复 → 400；作品 / 章节 / 角色跨作品 → 404；归档角色 → 409。
   */
  async createGroup(
    authorId: string,
    workId: string,
    input: CreateDuetTask
  ): Promise<DuetGroupView> {
    if (input.character_ids.length !== DUET_CHARACTER_LIMIT) {
      throw new BadRequestException({
        code: 'DUET_CHARACTER_LIMIT',
        message: '同场只支持 2 名角色'
      });
    }
    if (input.character_ids[0] === input.character_ids[1]) {
      throw new BadRequestException({
        code: 'DUET_SAME_CHARACTER',
        message: '同场两名角色不能是同一角色'
      });
    }

    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const chapter = await this.requireChapter(manager, workId, input.chapter_id);
    const characters = await this.requireCharacters(manager, workId, input.character_ids);
    const graphVersion = this.buildGraphVersion(workId, chapter, characters);

    // 注入快照各自独立解析（只读，不持有写事务，避免长时间锁章节 / 角色）
    const snapshots: DuetCharacterSnapshot[] = [];
    for (const character of characters) {
      snapshots.push(await this.resolveSnapshot(authorId, workId, chapter.id, character));
    }

    const groupId = randomUUID();
    await this.dataSource.transaction(async (tx) => {
      await this.assertOwnedWork(tx, authorId, workId);

      const groupRepo = tx.getRepository(CharacterDuetGroupEntity);
      await groupRepo.save(
        groupRepo.create({
          id: groupId,
          work_id: workId,
          chapter_id: chapter.id,
          character_ids: input.character_ids,
          status: 'running',
          graph_version: graphVersion
        })
      );

      const taskRepo = tx.getRepository(AiTaskEntity);
      for (const snapshot of snapshots) {
        const characterId = snapshot.character.id;
        await taskRepo.save(
          taskRepo.create({
            id: randomUUID(),
            idempotency_key: `duet-${groupId}-${characterId}`,
            work_id: workId,
            chapter_id: chapter.id,
            scope: 'character',
            tool: 'duet_character',
            agent_id: null,
            // 关联三字段（duetGroupId / characterId / graphVersion）写 input_summary；
            // character_ids 供生成链路只注入当前角色，duet_injection 为逐角色注入快照
            input_summary: {
              duetGroupId: groupId,
              characterId,
              graphVersion,
              character_ids: [characterId],
              duet_injection: {
                card_version: snapshot.card?.card_version ?? null,
                card_content: snapshot.card?.content ?? null,
                memory: snapshot.memory,
                relations: snapshot.relations
              }
            },
            base_version: chapter.version,
            status: 'queued',
            event_seq: 0,
            result_revision_set_id: null,
            error: null,
            attempts: 0,
            created_by: authorId
          })
        );
      }

      await this.audit.record(
        authorId,
        'duet_group_create',
        'duet_group',
        groupId,
        {
          chapter_id: chapter.id,
          character_ids: input.character_ids,
          graph_version: graphVersion
        },
        workId,
        tx
      );
    });

    return this.getGroup(authorId, workId, groupId);
  }

  /** 任务组状态与两条任务（按 character_ids 顺序标注）；跨作品 / 不存在 → 404 */
  async getGroup(authorId: string, workId: string, groupId: string): Promise<DuetGroupView> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);

    const group = await manager
      .getRepository(CharacterDuetGroupEntity)
      .findOneBy({ id: groupId, work_id: workId });
    if (!group) throw new NotFoundException('任务组不存在');

    // 按 duetGroupId 反查（走 idx_ai_tasks_input_summary_gin，不全表扫）
    const rows = (await manager.query(
      `SELECT id, status, input_summary, result_revision_set_id, created_at
         FROM ai_tasks
        WHERE work_id = $1 AND input_summary @> $2::jsonb`,
      [workId, JSON.stringify({ duetGroupId: groupId })]
    )) as TaskRow[];

    const characters = await manager.getRepository(CharacterEntity).find({
      where: { work_id: workId, id: In(group.character_ids) }
    });
    const nameById = new Map(characters.map((character) => [character.id, character.name]));
    const orderById = new Map(group.character_ids.map((id, index) => [id, index]));
    const characterIdOf = (row: TaskRow): string =>
      readString(asRecord(row.input_summary).characterId) ?? '';

    rows.sort((left, right) => {
      const leftIndex = orderById.get(characterIdOf(left)) ?? Number.MAX_SAFE_INTEGER;
      const rightIndex = orderById.get(characterIdOf(right)) ?? Number.MAX_SAFE_INTEGER;
      return leftIndex - rightIndex;
    });

    return {
      id: group.id,
      work_id: group.work_id,
      chapter_id: group.chapter_id,
      character_ids: group.character_ids,
      status: group.status as DuetStatus,
      graph_version: group.graph_version,
      created_at: new Date(group.created_at).toISOString(),
      tasks: rows.map((row) => this.toTaskView(row, nameById))
    };
  }

  private toTaskView(row: TaskRow, nameById: Map<string, string>): DuetTaskView {
    const summary = asRecord(row.input_summary);
    const injection = asRecord(summary.duet_injection);
    const memory = asRecord(injection.memory);
    const memoryCharacters = Array.isArray(memory.characters) ? memory.characters : [];
    const memoryEventIds = memoryCharacters.flatMap((character) => {
      const events = asRecord(character).events;
      return Array.isArray(events)
        ? events.map((event) => readString(asRecord(event).event_id)).filter((id): id is string => !!id)
        : [];
    });
    const relationRows = Array.isArray(injection.relations) ? injection.relations : [];
    const relations: DuetRelationRef[] = relationRows.flatMap((relation) => {
      const item = asRecord(relation);
      const relationId = readString(item.relation_id);
      const sourceId = readString(item.source_id);
      const targetId = readString(item.target_id);
      if (!relationId || !sourceId || !targetId) return [];
      return [{
        relation_id: relationId,
        source_id: sourceId,
        target_id: targetId,
        label: readString(item.label) ?? ''
      }];
    });

    const characterId = readString(summary.characterId) ?? '';
    return {
      id: row.id,
      character_id: characterId,
      character_name: nameById.get(characterId) ?? '',
      status: row.status,
      graph_version: readString(summary.graphVersion) ?? '',
      card_version: readString(injection.card_version),
      card_content: readString(injection.card_content),
      // 每任务只注入一个角色；仅回传该角色的事件 id，便于核对两任务不串记忆
      memory_event_ids: memoryEventIds,
      relations,
      result_revision_set_id: row.result_revision_set_id,
      created_at: new Date(row.created_at).toISOString()
    };
  }
}
