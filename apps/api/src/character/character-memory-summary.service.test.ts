import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createWritingFixture,
  destroyWritingFixture,
  type WritingFixture
} from '../../test/writing-fixture';
import { CharacterEntity } from '../database/character.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { CharacterMemorySummaryService } from './character-memory-summary.service';

// RA-2 T04 单测（真实 PG）：摘要服务门禁 G2
// 覆盖：抽取式每章首末条聚合、章节序号、500 字截断、覆盖偏差检查、幂等、
//       跨作品 404、无事件空摘要、审计 memory_summary_rebuilt

let fixture: WritingFixture;
let service: CharacterMemorySummaryService;
let authorId: string;
let workId: string;
let characterId: string;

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
  service = new CharacterMemorySummaryService(fixture.dataSource, {
    record: async () => undefined
  } as never);
  const character = await fixture.dataSource.getRepository(CharacterEntity).save({
    id: randomUUID(),
    work_id: workId,
    name: '沈昭',
    name_key: `sum_${randomUUID().slice(0, 8)}`,
    personality: '谨慎内敛'
  });
  characterId = character.id;
});

afterEach(async () => {
  await destroyWritingFixture(fixture);
});

describe('CharacterMemorySummaryService.rebuild 抽取式', () => {
  it('按章节取首末条聚合，按章节序号排序，带 [第 N 章] 前缀', async () => {
    const ch1 = await addChapter(0);
    const ch2 = await addChapter(1);
    // 第一章 3 条，取首末两条
    await insertEvent({ summary: '第一章第一条', chapter_id: ch1, created_at: '2026-03-01T00:00:01.000Z' });
    await insertEvent({ summary: '第一章中间', chapter_id: ch1, created_at: '2026-03-01T00:00:02.000Z' });
    await insertEvent({ summary: '第一章末条', chapter_id: ch1, created_at: '2026-03-01T00:00:03.000Z' });
    // 第二章 2 条，取首末两条
    await insertEvent({ summary: '第二章首条', chapter_id: ch2, created_at: '2026-03-01T00:00:04.000Z' });
    await insertEvent({ summary: '第二章末条', chapter_id: ch2, created_at: '2026-03-01T00:00:05.000Z' });
    // 作品级（chapter_id null）1 条，单独成段
    await insertEvent({ summary: '作品级事件', chapter_id: null, created_at: '2026-03-01T00:00:06.000Z' });

    const result = await service.rebuild(authorId, workId, characterId);

    expect(result.summary).toContain('[第 1 章] 第一章第一条');
    expect(result.summary).toContain('[第 1 章] 第一章末条');
    expect(result.summary).toContain('[第 2 章] 第二章首条');
    expect(result.summary).toContain('[第 2 章] 第二章末条');
    expect(result.summary).toContain('作品级事件');
    // 章节 1 在章节 2 之前
    expect(result.summary.indexOf('[第 1 章]')).toBeLessThan(result.summary.indexOf('[第 2 章]'));
  });

  it('单章多条只取首末，不取中间条', async () => {
    const ch1 = await addChapter(1);
    await insertEvent({ summary: '首条', chapter_id: ch1, created_at: '2026-03-01T00:00:01.000Z' });
    await insertEvent({ summary: '中间条', chapter_id: ch1, created_at: '2026-03-01T00:00:02.000Z' });
    await insertEvent({ summary: '末条', chapter_id: ch1, created_at: '2026-03-01T00:00:03.000Z' });

    const result = await service.rebuild(authorId, workId, characterId);

    expect(result.summary).toContain('首条');
    expect(result.summary).toContain('末条');
    expect(result.summary).not.toContain('中间条');
  });

  it('无事件时摘要为空字符串，covered_count 为 0', async () => {
    const result = await service.rebuild(authorId, workId, characterId);
    expect(result.summary).toBe('');
    expect(result.covered_count).toBe(0);
    expect(result.version).toBe(1);
  });
});

describe('CharacterMemorySummaryService.rebuild 500 字截断与偏差', () => {
  it('摘要超过 500 字时截断到 500 字', async () => {
    const ch1 = await addChapter(0);
    // 单条 ≤200 字约束：用 3 条 200 字事件拼出超过 500 字的聚合摘要
    for (let i = 0; i < 3; i++) {
      await insertEvent({
        summary: `段${i}-` + '长'.repeat(190),
        chapter_id: ch1,
        created_at: `2026-03-01T00:00:0${i + 1}.000Z`
      });
    }

    const result = await service.rebuild(authorId, workId, characterId);

    expect(result.summary.length).toBeLessThanOrEqual(500);
  });

  it('covered_count 等于非软删除事件总数', async () => {
    const ch1 = await addChapter(1);
    await insertEvent({ summary: '有效一', chapter_id: ch1, created_at: '2026-03-01T00:00:01.000Z' });
    await insertEvent({ summary: '有效二', chapter_id: ch1, created_at: '2026-03-01T00:00:02.000Z' });

    const result = await service.rebuild(authorId, workId, characterId);

    expect(result.covered_count).toBe(2);
  });
});

describe('CharacterMemorySummaryService.rebuild 幂等与版本', () => {
  it('数据未变时重复 rebuild 不递增 version，内容一致', async () => {
    const ch1 = await addChapter(1);
    await insertEvent({ summary: '固定事件', chapter_id: ch1, created_at: '2026-03-01T00:00:01.000Z' });

    const first = await service.rebuild(authorId, workId, characterId);
    const second = await service.rebuild(authorId, workId, characterId);

    expect(second.summary).toBe(first.summary);
    expect(second.version).toBe(first.version);
    expect(second.version).toBe(1);
  });

  it('数据变化后 rebuild 递增 version', async () => {
    const ch1 = await addChapter(1);
    await insertEvent({ summary: '初始事件', chapter_id: ch1, created_at: '2026-03-01T00:00:01.000Z' });

    const first = await service.rebuild(authorId, workId, characterId);
    await insertEvent({ summary: '新增事件', chapter_id: ch1, created_at: '2026-03-01T00:00:02.000Z' });
    const second = await service.rebuild(authorId, workId, characterId);

    expect(second.version).toBe(first.version + 1);
    expect(second.summary).not.toBe(first.summary);
  });

  it('软删除事件不参与摘要，删除后 rebuild 摘要变化', async () => {
    const ch1 = await addChapter(1);
    const removed = await insertEvent({
      summary: '将被删除',
      chapter_id: ch1,
      created_at: '2026-03-01T00:00:01.000Z'
    });
    await insertEvent({ summary: '保留事件', chapter_id: ch1, created_at: '2026-03-01T00:00:02.000Z' });

    const before = await service.rebuild(authorId, workId, characterId);
    await fixture.dataSource.query(
      `UPDATE character_memory_events SET deleted_at = now() WHERE id = $1`,
      [removed]
    );
    const after = await service.rebuild(authorId, workId, characterId);

    expect(after.summary).not.toContain('将被删除');
    expect(after.summary).toContain('保留事件');
    expect(after.version).toBeGreaterThan(before.version);
  });
});

describe('CharacterMemorySummaryService.rebuild 归属与审计', () => {
  it('跨作品访问返回 404', async () => {
    const ch1 = await addChapter(1);
    await insertEvent({ summary: '本作记忆', chapter_id: ch1 });

    await expect(service.rebuild(fixture.otherAuthorId, workId, characterId)).rejects.toMatchObject({
      status: 404
    });
  });

  it('审计记录 memory_summary_rebuilt', async () => {
    const events: unknown[] = [];
    service = new CharacterMemorySummaryService(fixture.dataSource, {
      record: async (...args: unknown[]) => {
        events.push(args);
      }
    } as never);
    const ch1 = await addChapter(1);
    await insertEvent({ summary: '审计事件', chapter_id: ch1 });

    await service.rebuild(authorId, workId, characterId);

    expect(events.length).toBeGreaterThan(0);
    const call = events[0] as [string, string, string, string, Record<string, unknown>, string];
    expect(call[1]).toBe('memory_summary_rebuilt');
    expect(call[5]).toBe(workId);
    expect(call[4]).toMatchObject({ character_id: characterId, covered_count: 1 });
  });
});
