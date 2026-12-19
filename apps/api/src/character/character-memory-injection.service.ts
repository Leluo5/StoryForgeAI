// RA-2 T05 生成前角色记忆注入：预算 + 最近 N 条 + 三级降级 + 渲染
// 依据：docs/02-技术与架构/角色记忆载体技术方案.md §五（注入）
//
// 边界（L2 服务层）：
// - 只读记忆事件与阶段摘要，不修改任何行。
// - 生成链路使用 resolveForGeneration（fail-open）：开关关闭、跨作品、无事件、DB 异常
//   均返回空注入，不抛错导致生成失败；渲染为纯函数，永不抛错。

import { Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import type {
  CharacterMemoryEventType,
  CharacterMemoryInjection,
  CharacterMemoryInjectionCharacter,
  CharacterMemoryInjectionEvent
} from '@storyforge/contracts';
import {
  CHARACTER_MEMORY_INJECTION_DEFAULT_RECENT,
  CHARACTER_MEMORY_INJECTION_DEGRADED_RECENT
} from '@storyforge/contracts';
import { CharacterEntity } from '../database/character.entity';
import { CharacterMemoryEventEntity } from '../database/character-memory-event.entity';
import { CharacterMemorySummaryEntity } from '../database/character-memory-summary.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { WorkEntity } from '../database/work.entity';
import { env } from '../config/env';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';

/** 默认预算上限：生成上下文总预算 32000 字 × 20%（§五「预算」15%–20%，取上限 20%） */
const DEFAULT_MAX_CHARS = 6400;

/**
 * 候选：服务层从 DB 读出的最小字段集。
 * 纯函数 planCharacterMemoryInjection 只依赖该结构，便于单测覆盖预算/降级/排序。
 */
export interface CharacterMemoryInjectionEventCandidate {
  event_id: string;
  chapter_no: number | null;
  chapter_id: string | null;
  event_type: CharacterMemoryEventType;
  summary: string;
  created_at: Date;
}

export interface CharacterMemoryInjectionCandidate {
  character_id: string;
  name: string;
  summary: string | null;
  covered_count: number;
  version: number;
  events: CharacterMemoryInjectionEventCandidate[];
}

/** 空注入（开关关闭 / fail-open / 空输入共用） */
export function emptyCharacterMemoryInjection(): CharacterMemoryInjection {
  return { characters: [], total_chars: 0, dropped_event_ids: [] };
}

/** 单条事件的字符成本：对齐渲染模板「- [第 N 章] {summary}」 */
function eventCost(event: CharacterMemoryInjectionEvent): number {
  return `- [第 ${event.chapter_no ?? 1} 章] ${event.summary}`.length;
}

/** 单个角色的字符成本：摘要 + 各事件 */
function characterCost(character: CharacterMemoryInjectionCharacter): number {
  return (character.summary?.length ?? 0) + character.events.reduce((sum, event) => sum + eventCost(event), 0);
}

/**
 * 排序：章节近的优先（chapter_no 升序，无章节关联最后）；同章按 created_at 倒序。
 */
function sortEvents(events: CharacterMemoryInjectionEventCandidate[]): CharacterMemoryInjectionEventCandidate[] {
  return [...events].sort((left, right) => {
    const ln = left.chapter_no ?? Number.MAX_SAFE_INTEGER;
    const rn = right.chapter_no ?? Number.MAX_SAFE_INTEGER;
    if (ln !== rn) return ln - rn;
    const time = right.created_at.getTime() - left.created_at.getTime();
    if (time !== 0) return time;
    return left.event_id.localeCompare(right.event_id);
  });
}

/** 事件标注：experience/decision 为角色亲历，told/relationship 为被告知（§五「标注」，禁止全知） */
function eventLabel(eventType: CharacterMemoryEventType): string {
  switch (eventType) {
    case 'experience':
    case 'decision':
      return '角色亲历';
    case 'told':
    case 'relationship':
      return '被告知';
  }
}

/**
 * 规划注入包（纯函数，永不抛错）：
 * 1. 无事件角色不注入（无内容贡献，直接跳过）。
 * 2. 每角色按「章节近优先 + 同章 created_at 倒序」取最近 N 条（默认 5，最多 10）。
 * 3. 预算超限三级降级：最近 N 条 → 最近 3 条 → 只保留摘要；落选进 dropped_event_ids。
 * 4. 摘要为 null 时只注入事件（内容仍可参考）。
 */
export function planCharacterMemoryInjection(
  candidates: CharacterMemoryInjectionCandidate[],
  options: { recent?: number; maxChars?: number } = {}
): CharacterMemoryInjection {
  const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
  const recent = options.recent ?? CHARACTER_MEMORY_INJECTION_DEFAULT_RECENT;
  const degradedRecent = CHARACTER_MEMORY_INJECTION_DEGRADED_RECENT;

  const characters: CharacterMemoryInjectionCharacter[] = [];
  const droppedEventIds: string[] = [];

  for (const candidate of candidates) {
    // 无事件角色不注入（无内容贡献）
    if (candidate.events.length === 0) continue;

    const ordered = sortEvents(candidate.events);
    const toContract = (event: CharacterMemoryInjectionEventCandidate): CharacterMemoryInjectionEvent => ({
      event_id: event.event_id,
      chapter_no: event.chapter_no,
      chapter_id: event.chapter_id,
      event_type: event.event_type,
      summary: event.summary
    });

    // 三级降级：最近 N 条 → 最近 3 条 → 只保留摘要（每级都重算字符成本）
    let count = recent;
    const toInjection = (selectedCount: number): CharacterMemoryInjectionCharacter => ({
      character_id: candidate.character_id,
      name: candidate.name,
      summary: candidate.summary,
      covered_count: candidate.covered_count,
      version: candidate.version,
      events: ordered.slice(0, selectedCount).map(toContract)
    });

    let character = toInjection(count);
    while (characterCost(character) > maxChars) {
      if (count > degradedRecent) {
        count = degradedRecent;
      } else if (count > 0) {
        count = 0;
      } else {
        break;
      }
      character = toInjection(count);
    }

    for (const event of ordered.slice(count)) droppedEventIds.push(event.event_id);
    characters.push(character);
  }

  return {
    characters,
    total_chars: characters.reduce((sum, character) => sum + characterCost(character), 0),
    dropped_event_ids: droppedEventIds
  };
}

/**
 * 渲染【角色记忆】块（纯函数，永不抛错）。
 * 位置约定：知识注入块之后、正文之前；空注入返回空字符串。
 */
export function renderCharacterMemoryPromptBlock(injection: CharacterMemoryInjection): string {
  if (injection.characters.length === 0) return '';
  const blocks = injection.characters.map((character) => {
    const header = [`【角色记忆】${character.name}`, `摘要：${character.summary ?? '-'}`];
    const events = character.events.map(
      (event) => `- [第 ${event.chapter_no ?? 1} 章]（${eventLabel(event.event_type)}）${event.summary}`
    );
    return [...header, '最近经历：', ...events].join('\n');
  });
  return blocks.join('\n\n');
}

/**
 * 角色记忆注入服务（生成链路）。
 * - resolveForGeneration：fail-open，任何异常返回空注入；开关关闭直接跳过（不是 404）。
 * - 调用方需自行写入 input_summary.memory 与 progress 事件（见 AiTaskProcessor）。
 */
@Injectable()
export class CharacterMemoryInjectionService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    /** 批次 4（敏感）：CHARACTER_MEMORY 运行态判定；缺省注入（单测直接 new）时回落 env 直读 */
    @Optional()
    @Inject(RuntimeFlagsService)
    private readonly runtimeFlags: RuntimeFlagsService | null = null
  ) {}

  /** 生成链路解析（fail-open）：关闭、跨作品、无事件、DB 异常均返回空注入。 */
  async resolveForGeneration(
    authorId: string,
    workId: string,
    characterIds: string[]
  ): Promise<CharacterMemoryInjection> {
    const enabled = this.runtimeFlags
      ? await this.runtimeFlags.isEnabled('CHARACTER_MEMORY', { authorId, workId })
      : env.CHARACTER_MEMORY;
    if (!enabled) return emptyCharacterMemoryInjection();
    void authorId; // 归属校验在事务内做（fail-open），签名保留 authorId 便于后续接入确认条
    try {
      return await this.resolveInternal(authorId, workId, characterIds);
    } catch {
      return emptyCharacterMemoryInjection();
    }
  }

  private async resolveInternal(
    authorId: string,
    workId: string,
    characterIds: string[]
  ): Promise<CharacterMemoryInjection> {
    const uniqueIds = [...new Set(characterIds)];
    if (uniqueIds.length === 0) return emptyCharacterMemoryInjection();

    return this.dataSource.transaction(async (manager) => {
      const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
      if (!work) return emptyCharacterMemoryInjection();

      const characters = await manager.getRepository(CharacterEntity).find({
        where: { id: In(uniqueIds), work_id: workId }
      });
      const byId = new Map(characters.map((character) => [character.id, character]));

      const candidates: CharacterMemoryInjectionCandidate[] = [];
      for (const characterId of uniqueIds) {
        const character = byId.get(characterId);
        // 角色不存在或不属于该作品：跳过（fail-open，不泄露存在性）
        if (!character) continue;

        const events = await this.loadActiveEvents(manager, workId, characterId);
        const chapterNos = await this.loadChapterNumbers(manager, events);
        const summaryRow = await this.loadSummaryRow(manager, workId, characterId);

        candidates.push({
          character_id: character.id,
          name: character.name,
          summary: summaryRow?.summary ?? null,
          covered_count: summaryRow?.covered_count ?? events.length,
          version: summaryRow?.version ?? 1,
          events: events.map((event) => ({
            event_id: event.id,
            chapter_no: event.chapter_id ? (chapterNos.get(event.chapter_id) ?? null) : null,
            chapter_id: event.chapter_id,
            event_type: event.event_type as CharacterMemoryEventType,
            summary: event.summary,
            created_at: new Date(event.created_at)
          }))
        });
      }

      return planCharacterMemoryInjection(candidates);
    });
  }

  /** 加载未软删除事件，按 created_at 升序（同刻 id 升序）。 */
  private async loadActiveEvents(
    manager: EntityManager,
    workId: string,
    characterId: string
  ): Promise<CharacterMemoryEventEntity[]> {
    return manager.getRepository(CharacterMemoryEventEntity).find({
      where: { work_id: workId, character_id: characterId, deleted_at: IsNull() },
      order: { created_at: 'ASC', id: 'ASC' }
    });
  }

  /** 章节序号：chapters.position + 1，与检索展示的「第 N 章」口径一致。 */
  private async loadChapterNumbers(
    manager: EntityManager,
    events: CharacterMemoryEventEntity[]
  ): Promise<Map<string, number>> {
    const chapterIds = [...new Set(events.map((event) => event.chapter_id).filter((id): id is string => !!id))];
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

  /** 阶段摘要：不存在返回 null（内容仍可注入事件）。 */
  private async loadSummaryRow(
    manager: EntityManager,
    workId: string,
    characterId: string
  ): Promise<CharacterMemorySummaryEntity | null> {
    return (
      (await manager
        .getRepository(CharacterMemorySummaryEntity)
        .findOneBy({ work_id: workId, character_id: characterId })) ?? null
    );
  }
}
