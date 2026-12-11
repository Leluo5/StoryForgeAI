import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createWritingFixture,
  destroyWritingFixture,
  type WritingFixture
} from '../../test/writing-fixture';
import { CharacterEntity } from '../database/character.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { env } from '../config/env';
import {
  CharacterMemoryInjectionService,
  planCharacterMemoryInjection,
  renderCharacterMemoryPromptBlock,
  emptyCharacterMemoryInjection,
  type CharacterMemoryInjectionCandidate
} from './character-memory-injection.service';

// RA-2 T05 单测（真实 PG）：注入服务门禁 G2
// 覆盖：最近 N 条默认 5/上限 10、预算超限三级降级（→最近 3 条→只留摘要）、
//       章节近优先 + 同章 created_at 倒序、渲染模板（【角色记忆】/摘要/最近经历/- [第 N 章]/亲历·被告知）、
//       跨作品 fail-open、无事件空注入、开关关闭跳过、total_chars 不超预算

let fixture: WritingFixture;
let service: CharacterMemoryInjectionService;
let authorId: string;
let workId: string;
let characterId: string;

// 开关默认关闭（生产灰度）；单测显式打开，结束后还原
let savedSwitch: boolean;

// position 为 0-based（与 chapters.position 列一致），显示序号 = position + 1
async function addChapter(position: number, title = `第${position + 1}章`): Promise<string> {
  const chapter = await fixture.dataSource.getRepository(ChapterEntity).save(
    fixture.dataSource.getRepository(ChapterEntity).create({
      id: randomUUID(),
      work_id: workId,
      volume_id: fixture.volumeId,
      title,
      position,
      document: {} as never,
      version: 0,
      content_hash: `hash-${randomUUID()}`
    })
  );
  return chapter.id;
}

interface InsertOptions {
  summary: string;
  event_type?: string;
  chapter_id?: string | null;
  created_at?: string;
}

async function insertEvent(opts: InsertOptions): Promise<string> {
  const id = randomUUID();
  await fixture.dataSource.query(
    `INSERT INTO character_memory_events
       (id, work_id, character_id, chapter_id, event_type, summary, source,
        source_ref, occurred_at, created_at, created_by, deleted_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      id,
      workId,
      characterId,
      opts.chapter_id ?? null,
      opts.event_type ?? 'experience',
      opts.summary,
      'author_confirmed',
      null,
      null,
      opts.created_at ?? '2026-03-01T00:00:00.000Z',
      authorId,
      null
    ]
  );
  return id;
}

beforeEach(async () => {
  fixture = await createWritingFixture();
  authorId = fixture.authorId;
  workId = fixture.workId;
  service = new CharacterMemoryInjectionService(fixture.dataSource);
  const character = await fixture.dataSource.getRepository(CharacterEntity).save({
    id: randomUUID(),
    work_id: workId,
    name: '沈昭',
    name_key: `inj_${randomUUID().slice(0, 8)}`,
    personality: '谨慎内敛'
  });
  characterId = character.id;
  savedSwitch = env.CHARACTER_MEMORY;
  env.CHARACTER_MEMORY = true;
});

afterEach(async () => {
  env.CHARACTER_MEMORY = savedSwitch;
  await destroyWritingFixture(fixture);
});

describe('CharacterMemoryInjectionService.resolveForGeneration 最近 N 条与排序', () => {
  it('默认取最近 5 条：章节近的优先，同章按 created_at 倒序', async () => {
    // 章节 3（position 2）最早发生
    const ch3 = await addChapter(2);
    // 章节 2（position 1）
    const ch2 = await addChapter(1);
    // 章节 1（position 0）最近
    const ch1 = await addChapter(0);

    // 章节 3：1 条
    await insertEvent({ summary: '章3事件', chapter_id: ch3, created_at: '2026-01-01T00:00:00.000Z' });
    // 章节 2：2 条，同章按 created_at 倒序 → 晚的在前
    await insertEvent({ summary: '章2早', chapter_id: ch2, created_at: '2026-02-01T00:00:00.000Z' });
    await insertEvent({ summary: '章2晚', chapter_id: ch2, created_at: '2026-02-01T00:00:01.000Z' });
    // 章节 1：3 条（最近章节）
    await insertEvent({ summary: '章1早', chapter_id: ch1, created_at: '2026-03-01T00:00:00.000Z' });
    await insertEvent({ summary: '章1中', chapter_id: ch1, created_at: '2026-03-01T00:00:01.000Z' });
    await insertEvent({ summary: '章1晚', chapter_id: ch1, created_at: '2026-03-01T00:00:02.000Z' });

    const injection = await service.resolveForGeneration(authorId, workId, [characterId]);

    // 注入字符按章节近优先：章1 三条、章2 两条；章3 因超过最近 5 条被丢
    const summaries = injection.characters[0]!.events.map((event) => event.summary);
    expect(summaries).toEqual(['章1晚', '章1中', '章1早', '章2晚', '章2早']);
    // 章节序号正确（position+1）
    expect(injection.characters[0]!.events[0]!.chapter_no).toBe(1);
    expect(injection.characters[0]!.events[3]!.chapter_no).toBe(2);
    // 章3 事件进入 dropped
    expect(injection.dropped_event_ids).toHaveLength(1);
  });

  it('同章内按 created_at 倒序，最新优先', async () => {
    const ch1 = await addChapter(0);
    await insertEvent({ summary: '旧', chapter_id: ch1, created_at: '2026-03-01T00:00:00.000Z' });
    await insertEvent({ summary: '新', chapter_id: ch1, created_at: '2026-03-01T00:00:05.000Z' });

    const injection = await service.resolveForGeneration(authorId, workId, [characterId]);
    expect(injection.characters[0]!.events.map((event) => event.summary)).toEqual(['新', '旧']);
  });

  it('无事件返回空注入', async () => {
    const injection = await service.resolveForGeneration(authorId, workId, [characterId]);
    expect(injection.characters).toHaveLength(0);
    expect(injection.total_chars).toBe(0);
    expect(injection.dropped_event_ids).toHaveLength(0);
  });

  it('空 characterIds 返回空注入', async () => {
    const injection = await service.resolveForGeneration(authorId, workId, []);
    expect(injection).toEqual(emptyCharacterMemoryInjection());
  });

  it('total_chars 不超过预算上限（15%–20% 区间：默认取 20% 上限 6400）', async () => {
    const ch1 = await addChapter(0);
    // 构造大摘要事件（≤200 字契约上限），使注入总量逼近预算
    for (let i = 0; i < 10; i++) {
      await insertEvent({
        summary: `事${i}-` + '长'.repeat(190),
        chapter_id: ch1,
        created_at: `2026-03-01T00:00:${String(i).padStart(2, '0')}.000Z`
      });
    }

    const injection = await service.resolveForGeneration(authorId, workId, [characterId]);
    expect(injection.total_chars).toBeGreaterThan(0);
    expect(injection.total_chars).toBeLessThanOrEqual(6400);
  });
});

describe('CharacterMemoryInjectionService.resolveForGeneration 归属与开关', () => {
  it('跨作品访问 fail-open 返回空注入', async () => {
    const ch1 = await addChapter(1);
    await insertEvent({ summary: '本作记忆', chapter_id: ch1 });

    const injection = await service.resolveForGeneration(fixture.otherAuthorId, workId, [characterId]);
    expect(injection).toEqual(emptyCharacterMemoryInjection());
  });

  it('开关关闭时跳过注入（fail-open 返回空注入）', async () => {
    const ch1 = await addChapter(1);
    await insertEvent({ summary: '本作记忆', chapter_id: ch1 });

    env.CHARACTER_MEMORY = false;
    const injection = await service.resolveForGeneration(authorId, workId, [characterId]);
    expect(injection).toEqual(emptyCharacterMemoryInjection());
  });
});

describe('planCharacterMemoryInjection 纯函数', () => {
  const chapterIdOf = (): string => randomUUID();
  const at = (iso: string): Date => new Date(iso);
  const baseTime = '2026-03-01T00:00:00.000Z';

  it('默认最近 5 条；超出进 dropped_event_ids', () => {
    const candidate: CharacterMemoryInjectionCandidate = {
      character_id: characterId,
      name: '沈昭',
      summary: '经历丰富',
      covered_count: 6,
      version: 1,
      events: [0, 1, 2, 3, 4, 5].map((index) => ({
        event_id: randomUUID(),
        chapter_id: chapterIdOf(),
        chapter_no: 1,
        event_type: 'experience',
        summary: `事件${index}`,
        created_at: at(baseTime)
      }))
    };

    const injection = planCharacterMemoryInjection([candidate]);
    expect(injection.characters[0]!.events).toHaveLength(5);
    expect(injection.dropped_event_ids).toHaveLength(1);
  });

  it('最近 N 条上限 10 条', () => {
    const candidate: CharacterMemoryInjectionCandidate = {
      character_id: characterId,
      name: '沈昭',
      summary: null,
      covered_count: 12,
      version: 1,
      events: Array.from({ length: 12 }, (_, index) => ({
        event_id: randomUUID(),
        chapter_id: chapterIdOf(),
        chapter_no: 1,
        event_type: 'experience',
        summary: `事件${index}`,
        created_at: at(baseTime)
      }))
    };

    const injection = planCharacterMemoryInjection([candidate], { recent: 10 });
    expect(injection.characters[0]!.events).toHaveLength(10);
    expect(injection.dropped_event_ids).toHaveLength(2);
  });

  it('超限三级降级：最近 N 条 → 最近 3 条 → 只保留摘要', () => {
    const candidate: CharacterMemoryInjectionCandidate = {
      character_id: characterId,
      name: '沈昭',
      summary: '一句话总结',
      covered_count: 6,
      version: 1,
      events: [0, 1, 2, 3, 4, 5].map((index) => ({
        event_id: randomUUID(),
        chapter_id: chapterIdOf(),
        chapter_no: 1,
        event_type: 'experience',
        summary: `事件${index}`,
        created_at: at(baseTime)
      }))
    };

    // 预算收紧到只放得下 3 条以内：触发第二级降级（每条事件行约 13 字，3 条 + 摘要 ≈ 44 字）
    const degraded = planCharacterMemoryInjection([candidate], { maxChars: 50 });
    expect(degraded.characters[0]!.events).toHaveLength(3);
    expect(degraded.total_chars).toBeLessThanOrEqual(50);

    // 预算收紧到只放得下摘要：第三级降级，只保留摘要
    const summaryOnly = planCharacterMemoryInjection([candidate], { maxChars: 10 });
    expect(summaryOnly.characters[0]!.events).toHaveLength(0);
    expect(summaryOnly.characters[0]!.summary).toBe('一句话总结');
  });

  it('渲染模板包含【角色记忆】、摘要、最近经历与 [第 N 章]', () => {
    const injection = planCharacterMemoryInjection([
      {
        character_id: characterId,
        name: '沈昭',
        summary: '经历丰富',
        covered_count: 3,
        version: 1,
        events: [
          { event_id: randomUUID(), chapter_no: 2, chapter_id: chapterIdOf(), event_type: 'experience', summary: '在宗门历练', created_at: at(baseTime) }
        ]
      }
    ]);

    const block = renderCharacterMemoryPromptBlock(injection);
    expect(block).toContain('【角色记忆】沈昭');
    expect(block).toContain('摘要：经历丰富');
    expect(block).toContain('最近经历：');
    expect(block).toContain('- [第 2 章]（角色亲历）在宗门历练');
  });

  it('标注亲历与被告知', () => {
    const injection = planCharacterMemoryInjection([
      {
        character_id: characterId,
        name: '沈昭',
        summary: null,
        covered_count: 0,
        version: 1,
        events: [
          { event_id: randomUUID(), chapter_no: 1, chapter_id: chapterIdOf(), event_type: 'experience', summary: '亲历事件', created_at: at(baseTime) },
          { event_id: randomUUID(), chapter_no: 1, chapter_id: chapterIdOf(), event_type: 'told', summary: '被告知事件', created_at: at(baseTime) }
        ]
      }
    ]);

    const block = renderCharacterMemoryPromptBlock(injection);
    expect(block).toContain('（角色亲历）');
    expect(block).toContain('（被告知）');
  });

  it('空注入渲染为空字符串', () => {
    expect(renderCharacterMemoryPromptBlock(emptyCharacterMemoryInjection())).toBe('');
  });
});
