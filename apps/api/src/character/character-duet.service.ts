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
import {
  applyOperations,
  canonicalizeContent,
  newPid,
  replaceDocumentOperations
} from '@storyforge/editor-schema';
import { extractPlainText, normalizePlainText } from '../writing/chapter-text';
import type {
  CharacterMemoryInjection,
  CreateDuetTask,
  DuetMerge,
  DuetStatus
} from '@storyforge/contracts';
import { AiTaskEntity } from '../database/ai-task.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { CharacterDuetGroupEntity } from '../database/character-duet-group.entity';
import { CharacterEntity } from '../database/character.entity';
import { RevisionSetEntity } from '../database/revision-set.entity';
import { VersionSnapshotEntity } from '../database/version-snapshot.entity';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from '../revision/audit.service';
import { CharacterMemoryInjectionService } from './character-memory-injection.service';
import { CharacterProfileCardService } from './character-profile-card.service';
import { CharacterRelationService } from './character-relation.service';

// RA-5 T09/T10 同场任务组、并行运行时与合并（技术方案 §4.2~§4.4、任务规划 T09/T10、门禁 G5）。
// 首版只做 2 人「对峙（并行独白）」：创建 duet_groups + 每角色一条 ai_tasks。
// - 关联字段一律写 ai_tasks.input_summary（duetGroupId / characterId / graphVersion），
//   ai_tasks 没有 context 列，禁止写 context。
// - 每角色独立注入：记忆（复用 RA-2 resolveForGeneration）、人设压缩卡、当前章节生效关系边；
//   两名角色不共享任何注入结果，结果按 characterId 标注。
// - graph_version 为创建时的图谱快照版本，与两条任务的 input_summary.graphVersion 一致。
// - T10 运行时：recordTaskResult / recordTaskFailure 由执行器回写结果并驱动任务组状态机
//   （running → partial | failed）；retryFailed 只重建失败方的任务（复用同一 duetGroupId）。
// - T10 合并：作者 confirmed 后按结果角色合并，写回走章节行锁（作品写入路径锁）+ AI 修订集；
//   同一段落两名角色都有结果时返回冲突清单，由作者用 selected_character_ids 选择，不自动取舍。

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
  /** 该角色已回写的结果（未回写为 null） */
  result_text: string | null;
  anchor_pid: string | null;
  created_at: string;
}

/** 合并采用的一条结果：按角色与来源任务标注 */
export interface DuetMergeSelection {
  character_id: string;
  task_id: string;
  anchor_pid: string | null;
}

export interface DuetMergeResult {
  group_id: string;
  revision_set_id: string;
  base_version: number;
  version: number;
  merged: DuetMergeSelection[];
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

/** 运行时读出的任务行（retry 复制字段 + 状态机判定） */
interface DuetTaskRow extends TaskRow {
  work_id: string;
  chapter_id: string | null;
  scope: string;
  tool: string;
  agent_id: string | null;
  base_version: number;
  error: Record<string, unknown> | null;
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
    const rows = await this.loadTasks(manager, workId, groupId);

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
    const result = asRecord(summary.duet_result);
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
      result_text: readString(result.text),
      anchor_pid: readString(result.anchor_pid),
      created_at: new Date(row.created_at).toISOString()
    };
  }

  // ──────────────────── RA-5 T10 并行运行时、失败隔离与合并 ────────────────────

  /** 按 duetGroupId 读出任务行（走 GIN 索引）；getGroup 与运行时共用 */
  private async loadTasks(
    manager: EntityManager,
    workId: string,
    groupId: string
  ): Promise<DuetTaskRow[]> {
    return (await manager.query(
      `SELECT id, work_id, chapter_id, scope, tool, agent_id, input_summary,
              base_version, status, result_revision_set_id, error, created_at
         FROM ai_tasks
        WHERE work_id = $1 AND input_summary @> $2::jsonb`,
      [workId, JSON.stringify({ duetGroupId: groupId })]
    )) as DuetTaskRow[];
  }

  /** 锁任务组行：同组的状态推进（结果回写 / 重试 / 合并）串行化 */
  private async lockGroup(
    manager: EntityManager,
    workId: string,
    groupId: string
  ): Promise<CharacterDuetGroupEntity> {
    const group = await manager
      .getRepository(CharacterDuetGroupEntity)
      .createQueryBuilder('g')
      .where('g.id = :groupId', { groupId })
      .andWhere('g.work_id = :workId', { workId })
      .setLock('pessimistic_write')
      .getOne();
    if (!group) throw new NotFoundException('任务组不存在');
    return group;
  }

  /** 每角色取最新任务（重试后旧失败任务不再参与状态判定） */
  private latestTaskFor(tasks: DuetTaskRow[], characterId: string): DuetTaskRow | undefined {
    return tasks
      .filter((task) => readString(asRecord(task.input_summary).characterId) === characterId)
      .sort((left, right) => {
        const time = new Date(right.created_at).getTime() - new Date(left.created_at).getTime();
        return time !== 0 ? time : right.id.localeCompare(left.id);
      })[0];
  }

  /**
   * 状态机：一方失败、另一方保留 → partial；两方都失败 → failed；否则 running。
   * 已合并（merged）不再回退。
   */
  private async syncGroupStatus(
    manager: EntityManager,
    group: CharacterDuetGroupEntity,
    tasks: DuetTaskRow[]
  ): Promise<void> {
    if (group.status === 'merged') return;
    const latest = group.character_ids
      .map((characterId) => this.latestTaskFor(tasks, characterId))
      .filter((task): task is DuetTaskRow => !!task);
    if (latest.length === 0) return;
    const next: DuetStatus = latest.every((task) => task.status === 'failed')
      ? 'failed'
      : latest.some((task) => task.status === 'failed')
        ? 'partial'
        : 'running';
    if (group.status !== next) {
      group.status = next;
      await manager.save(group);
    }
  }

  /**
   * 运行时回写单角色结果（执行器调用）：结果按 characterId 与来源任务标注，
   * 写入 input_summary.duet_result，任务置 succeeded 并推进任务组状态。
   */
  async recordTaskResult(
    authorId: string,
    workId: string,
    groupId: string,
    input: { character_id: string; text: string; anchor_pid?: string | null }
  ): Promise<DuetGroupView> {
    const text = input.text?.trim() ?? '';
    if (!text) {
      throw new BadRequestException({ code: 'DUET_RESULT_EMPTY', message: '结果内容不能为空' });
    }

    await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const group = await this.lockGroup(manager, workId, groupId);
      if (group.status === 'merged') {
        throw new ConflictException({ code: 'DUET_GROUP_MERGED', message: '任务组已合并' });
      }
      const tasks = await this.loadTasks(manager, workId, groupId);
      const target = this.latestTaskFor(tasks, input.character_id);
      if (!target) throw new NotFoundException('同场任务不存在');
      if (target.status === 'succeeded') {
        throw new ConflictException({ code: 'DUET_TASK_ALREADY_SUCCEEDED', message: '该角色任务已有结果' });
      }

      const anchorPid = input.anchor_pid?.trim() || null;
      const summary = {
        ...asRecord(target.input_summary),
        duet_result: { characterId: input.character_id, taskId: target.id, text, anchor_pid: anchorPid }
      };
      await manager
        .getRepository(AiTaskEntity)
        .update({ id: target.id }, { input_summary: summary, status: 'succeeded', error: null });

      await this.syncGroupStatus(
        manager,
        group,
        tasks.map((task) =>
          task.id === target.id ? { ...task, status: 'succeeded', input_summary: summary } : task
        )
      );
      await this.audit.record(
        authorId,
        'duet_task_result',
        'ai_task',
        target.id,
        { duet_group_id: groupId, character_id: input.character_id, anchor_pid: anchorPid },
        workId,
        manager
      );
    });

    return this.getGroup(authorId, workId, groupId);
  }

  /** 运行时回写单角色失败：失败方保留 failed，另一方结果不受影响（失败隔离） */
  async recordTaskFailure(
    authorId: string,
    workId: string,
    groupId: string,
    input: { character_id: string; message: string; code?: string }
  ): Promise<DuetGroupView> {
    await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const group = await this.lockGroup(manager, workId, groupId);
      if (group.status === 'merged') {
        throw new ConflictException({ code: 'DUET_GROUP_MERGED', message: '任务组已合并' });
      }
      const tasks = await this.loadTasks(manager, workId, groupId);
      const target = this.latestTaskFor(tasks, input.character_id);
      if (!target) throw new NotFoundException('同场任务不存在');
      if (target.status === 'failed') {
        throw new ConflictException({ code: 'DUET_TASK_ALREADY_FAILED', message: '该角色任务已失败' });
      }

      const error = { message: input.message, code: input.code ?? 'DUET_TASK_FAILED', retryable: false };
      await manager
        .getRepository(AiTaskEntity)
        .update({ id: target.id }, { status: 'failed', error });

      await this.syncGroupStatus(
        manager,
        group,
        tasks.map((task) => (task.id === target.id ? { ...task, status: 'failed', error } : task))
      );
      await this.audit.record(
        authorId,
        'duet_task_failed',
        'ai_task',
        target.id,
        { duet_group_id: groupId, character_id: input.character_id, ...error },
        workId,
        manager
      );
    });

    return this.getGroup(authorId, workId, groupId);
  }

  /**
   * 只重试失败方：为每个失败角色新建一条 queued 任务，复用同一 duetGroupId / graphVersion
   * 与既有注入快照；成功方结果保留不动。
   */
  async retryFailed(authorId: string, workId: string, groupId: string): Promise<DuetGroupView> {
    await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const group = await this.lockGroup(manager, workId, groupId);
      if (group.status === 'merged') {
        throw new ConflictException({ code: 'DUET_GROUP_MERGED', message: '任务组已合并' });
      }
      const tasks = await this.loadTasks(manager, workId, groupId);
      const failed = group.character_ids
        .map((characterId) => this.latestTaskFor(tasks, characterId))
        .filter((task): task is DuetTaskRow => !!task && task.status === 'failed');
      if (failed.length === 0) {
        throw new ConflictException({ code: 'DUET_NO_FAILED_TASK', message: '没有需要重试的失败任务' });
      }

      const taskRepo = manager.getRepository(AiTaskEntity);
      for (const task of failed) {
        const characterId = readString(asRecord(task.input_summary).characterId)!;
        const attempt = tasks.filter(
          (row) => readString(asRecord(row.input_summary).characterId) === characterId
        ).length;
        const summary = { ...asRecord(task.input_summary) };
        delete summary.duet_result;
        await taskRepo.save(
          taskRepo.create({
            id: randomUUID(),
            idempotency_key: `duet-${groupId}-${characterId}-r${attempt}`,
            work_id: workId,
            chapter_id: task.chapter_id,
            scope: 'character',
            tool: task.tool,
            agent_id: task.agent_id,
            input_summary: summary,
            base_version: task.base_version,
            status: 'queued',
            event_seq: 0,
            result_revision_set_id: null,
            error: null,
            attempts: 0,
            created_by: authorId
          })
        );
      }

      await this.syncGroupStatus(manager, group, await this.loadTasks(manager, workId, groupId));
      await this.audit.record(
        authorId,
        'duet_group_retry',
        'duet_group',
        groupId,
        { character_ids: failed.map((task) => readString(asRecord(task.input_summary).characterId)) },
        workId,
        manager
      );
    });

    return this.getGroup(authorId, workId, groupId);
  }

  /**
   * 作者确认合并：把选定角色的结果按段落追加到章节，走章节行锁 + AI 修订集并立即落地正文。
   * - confirmed 由契约保证为 true（false / 缺省在控制器 400）
   * - 同一段落（相同非空 anchor_pid）两名角色都有结果 → 409 冲突清单，要求作者用
   *   selected_character_ids 选择，不自动取舍
   * - 合并结果标 characterId 与来源任务（审计与返回值）
   */
  async mergeGroup(
    authorId: string,
    workId: string,
    groupId: string,
    input: DuetMerge
  ): Promise<DuetMergeResult> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const group = await this.lockGroup(manager, workId, groupId);
      if (group.status === 'merged') {
        throw new ConflictException({ code: 'DUET_GROUP_MERGED', message: '任务组已合并' });
      }
      if (group.status === 'failed') {
        throw new ConflictException({ code: 'DUET_GROUP_FAILED', message: '两方任务均失败，无可合并结果' });
      }

      const tasks = await this.loadTasks(manager, workId, groupId);
      const results = new Map<string, { task: DuetTaskRow; text: string; anchorPid: string | null }>();
      for (const characterId of group.character_ids) {
        const task = this.latestTaskFor(tasks, characterId);
        if (!task || task.status !== 'succeeded') continue;
        const result = asRecord(asRecord(task.input_summary).duet_result);
        const text = readString(result.text);
        if (!text) continue;
        results.set(characterId, { task, text, anchorPid: readString(result.anchor_pid) });
      }
      if (results.size === 0) {
        throw new ConflictException({
          code: 'DUET_TASK_NOT_READY',
          message: '暂无可合并的角色结果'
        });
      }

      const selectedIds = input.selected_character_ids;
      if (selectedIds) {
        const missing = selectedIds.filter((characterId) => !results.has(characterId));
        if (missing.length > 0) {
          throw new ConflictException({
            code: 'DUET_RESULT_MISSING',
            message: '所选角色暂无可合并结果',
            details: { code: 'DUET_RESULT_MISSING', missing_character_ids: missing }
          });
        }
      }
      const candidates = group.character_ids
        .filter((characterId) => results.has(characterId))
        .filter((characterId) => !selectedIds || selectedIds.includes(characterId))
        .map((characterId) => ({ characterId, ...results.get(characterId)! }));

      // 冲突：同一非空锚点被两名角色同时写入（不自动取舍）
      const byAnchor = new Map<string, typeof candidates>();
      for (const candidate of candidates) {
        if (!candidate.anchorPid) continue;
        const bucket = byAnchor.get(candidate.anchorPid) ?? [];
        bucket.push(candidate);
        byAnchor.set(candidate.anchorPid, bucket);
      }
      const conflicts = [...byAnchor.entries()]
        .filter(([, list]) => list.length > 1)
        .map(([anchorPid, list]) => ({
          anchor_pid: anchorPid,
          candidates: list.map((candidate) => ({
            character_id: candidate.characterId,
            task_id: candidate.task.id,
            excerpt: candidate.text.slice(0, 60)
          }))
        }));
      if (conflicts.length > 0) {
        throw new ConflictException({
          code: 'DUET_MERGE_CONFLICT',
          message: '同一段落两名角色都有结果，请选择本次采用的角色',
          details: { code: 'DUET_MERGE_CONFLICT', conflicts }
        });
      }

      // 作品写入路径锁：锁章节行（与 chapter-save 同一并发控制点）
      const chapter = await manager
        .getRepository(ChapterEntity)
        .createQueryBuilder('chapter')
        .where('chapter.id = :chapterId', { chapterId: group.chapter_id })
        .andWhere('chapter.work_id = :workId', { workId })
        .setLock('pessimistic_write')
        .getOne();
      if (!chapter) throw new NotFoundException('章节不存在');

      const candidateDocument = this.buildMergedDocument(
        chapter.document,
        candidates.map((candidate) => candidate.text)
      );
      const operations = replaceDocumentOperations(chapter.document, candidateDocument);
      if (operations.length === 0) {
        throw new ConflictException({ code: 'DUET_NO_CHANGE', message: '合并内容与正文一致' });
      }
      const nextDocument = applyOperations(chapter.document, operations);

      const baseVersion = chapter.version;
      const revisionSetId = randomUUID();
      // 先落 AI 修订集，快照再引用（version_snapshots.revision_set_id 有外键）
      const revisionRepo = manager.getRepository(RevisionSetEntity);
      await revisionRepo.save(
        revisionRepo.create({
          id: revisionSetId,
          chapter_id: chapter.id,
          base_version: baseVersion,
          actor_type: 'ai',
          actor_id: null,
          operations: operations.map((step, index) => ({ index, step, status: 'accepted' })),
          status: 'resolved',
          ai_set: true
        })
      );

      // 合并前自动快照（与接受 AI 修订同一策略）
      const snapshotRepo = manager.getRepository(VersionSnapshotEntity);
      const snapshot = await snapshotRepo.findOneBy({
        chapter_id: chapter.id,
        version_no: baseVersion
      });
      if (!snapshot) {
        await snapshotRepo.save(
          snapshotRepo.create({
            id: randomUUID(),
            chapter_id: chapter.id,
            version_no: baseVersion,
            document: chapter.document as unknown as Record<string, unknown>,
            content_hash: createHash('sha256').update(canonicalizeContent(chapter.document)).digest('hex'),
            created_by: authorId,
            note: '自动快照（同场合并前）',
            change_type: 'auto',
            revision_set_id: revisionSetId
          })
        );
      }

      const nextDocumentJson = nextDocument.toJSON();
      chapter.document = nextDocumentJson;
      chapter.version = baseVersion + 1;
      chapter.content_hash = createHash('sha256').update(canonicalizeContent(nextDocumentJson)).digest('hex');
      // W21：双人戏合并写正文时同步搜索纯文本与最后编辑时间
      chapter.search_text = normalizePlainText(extractPlainText(nextDocumentJson));
      chapter.last_edited_at = new Date();
      await manager.save(chapter);

      group.status = 'merged';
      await manager.save(group);

      const merged: DuetMergeSelection[] = candidates.map((candidate) => ({
        character_id: candidate.characterId,
        task_id: candidate.task.id,
        anchor_pid: candidate.anchorPid
      }));
      await this.audit.record(
        authorId,
        'revision_create',
        'revision_set',
        revisionSetId,
        {
          chapter_id: chapter.id,
          actor_type: 'ai',
          base_version: baseVersion,
          operation_count: operations.length,
          ai_set: true,
          source: 'duet_merge'
        },
        workId,
        manager
      );
      await this.audit.record(
        authorId,
        'duet_merge',
        'duet_group',
        group.id,
        { chapter_id: chapter.id, revision_set_id: revisionSetId, merged },
        workId,
        manager
      );

      return {
        group_id: group.id,
        revision_set_id: revisionSetId,
        base_version: baseVersion,
        version: chapter.version,
        merged
      };
    });
  }

  /** 合并候选文档：保留原正文块，按结果顺序追加段落（每段独立 pid） */
  private buildMergedDocument(base: unknown, texts: string[]): Record<string, unknown> {
    const document = asRecord(base);
    const content = Array.isArray(document.content) ? document.content : [];
    const paragraphs = texts.flatMap((text) =>
      text
        .split(/\n+/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .map((line) => ({
          type: 'paragraph',
          attrs: { pid: newPid() },
          content: [{ type: 'text', text: line }]
        }))
    );
    return { type: 'doc', content: [...content, ...paragraphs] };
  }
}
