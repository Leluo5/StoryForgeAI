import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createWritingFixture,
  destroyWritingFixture,
  type WritingFixture
} from '../../test/writing-fixture';
import { WorkService } from '../writing/work.service';
import { CharacterEntity } from '../database/character.entity';
import { CharacterMemoryQueryService } from './character-memory-query.service';

// RA-2 T03 单测（真实 PG）：检索服务门禁 G1
// 覆盖：最近 N（默认 20 上限 50）、章节过滤、类型过滤、关键词（全文索引）、
//       软删除排除、跨作品 404、分页稳定、limit 超限 400、无匹配空数组

let fixture: WritingFixture;
let service: CharacterMemoryQueryService;
let authorId: string;
let workId: string;
let characterId: string;

interface InsertOptions {
  summary: string;
  event_type?: string;
  chapter_id?: string | null;
  created_at?: string;
  deleted_at?: string | null;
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
      opts.deleted_at ?? null
    ]
  );
  return id;
}

beforeEach(async () => {
  fixture = await createWritingFixture();
  authorId = fixture.authorId;
  workId = fixture.workId;
  service = new CharacterMemoryQueryService(fixture.dataSource);
  const character = await fixture.dataSource.getRepository(CharacterEntity).save({
    id: randomUUID(),
    work_id: workId,
    name: '沈昭',
    name_key: `memq_${randomUUID().slice(0, 8)}`,
    personality: '谨慎内敛'
  });
  characterId = character.id;
});

afterEach(async () => {
  await destroyWritingFixture(fixture);
});

describe('CharacterMemoryQueryService.search 最近 N', () => {
  it('缺省 limit 返回最近 20 条，按 created_at 倒序', async () => {
    for (let i = 1; i <= 25; i++) {
      await insertEvent({
        summary: `事件 ${i}`,
        created_at: `2026-03-01T00:00:${String(i).padStart(2, '0')}.000Z`
      });
    }

    const events = await service.search(authorId, workId, characterId, {});

    expect(events).toHaveLength(20);
    // 最新一条是第 25 条，倒序排列
    expect(events[0]!.summary).toBe('事件 25');
    expect(events[19]!.summary).toBe('事件 6');
  });

  it('limit 上限 50，最多返回 50 条', async () => {
    for (let i = 1; i <= 60; i++) {
      await insertEvent({ summary: `事件 ${i}` });
    }

    const events = await service.search(authorId, workId, characterId, { limit: 50 });

    expect(events).toHaveLength(50);
  });

  it('limit 超过 50 返回 400', async () => {
    await expect(service.search(authorId, workId, characterId, { limit: 100 })).rejects.toMatchObject({
      status: 400
    });
  });
});

describe('CharacterMemoryQueryService.search 维度过滤', () => {
  it('按章节过滤：只返回指定章节的事件', async () => {
    await insertEvent({ summary: '第一章事件', chapter_id: fixture.chapterId });
    // 作品级事件（chapter_id 为 null）作为对照组
    await insertEvent({ summary: '作品级事件', chapter_id: null });

    const events = await service.search(authorId, workId, characterId, {
      chapter_id: fixture.chapterId
    });

    expect(events).toHaveLength(1);
    expect(events[0]!.summary).toBe('第一章事件');
  });

  it('按类型过滤：只返回指定 event_type', async () => {
    await insertEvent({ summary: '经历事件', event_type: 'experience' });
    await insertEvent({ summary: '决定事件', event_type: 'decision' });

    const events = await service.search(authorId, workId, characterId, { event_type: 'decision' });

    expect(events).toHaveLength(1);
    expect(events[0]!.summary).toBe('决定事件');
  });

  it('关键词命中：全文检索返回匹配事件', async () => {
    await insertEvent({ summary: 'found the ancient bell in the old well' });
    await insertEvent({ summary: 'walked to the market to buy rice' });

    const events = await service.search(authorId, workId, characterId, { q: 'ancient bell' });

    expect(events).toHaveLength(1);
    expect(events[0]!.summary).toContain('ancient bell');
  });

  it('关键词无命中返回空数组', async () => {
    await insertEvent({ summary: 'found the ancient bell' });

    const events = await service.search(authorId, workId, characterId, { q: 'nonexistentword' });

    expect(events).toHaveLength(0);
  });

  it('关键词超过 2 个词返回 400', async () => {
    await expect(service.search(authorId, workId, characterId, { q: 'a b c' })).rejects.toMatchObject({
      status: 400
    });
  });
});

describe('CharacterMemoryQueryService.search 生命周期与隔离', () => {
  it('软删除行不返回', async () => {
    const live = await insertEvent({ summary: '有效事件', created_at: '2026-03-01T00:00:00.000Z' });
    await insertEvent({
      summary: '已删除事件',
      created_at: '2026-03-01T00:00:01.000Z',
      deleted_at: '2026-03-02T00:00:00.000Z'
    });

    const events = await service.search(authorId, workId, characterId, {});

    expect(events).toHaveLength(1);
    expect(events[0]!.id).toBe(live);
  });

  it('跨作品访问返回 404，不返回其他角色记忆', async () => {
    await insertEvent({ summary: '本作记忆' });

    // 非本人作品 → 404
    await expect(
      service.search(fixture.otherAuthorId, workId, characterId, {})
    ).rejects.toMatchObject({ status: 404 });

    // 角色属于另一部作品：用本作 workId + 他作角色 id 访问 → 角色不在本作 → 404，本作记忆不泄漏
    const otherWork = await new WorkService(fixture.dataSource).create(authorId, {
      title: '另一部作品',
      description: '用于跨作品隔离测试'
    });
    const otherCharacter = await fixture.dataSource.getRepository(CharacterEntity).save({
      id: randomUUID(),
      work_id: otherWork.work.id,
      name: '林澈',
      name_key: `memq_${randomUUID().slice(0, 8)}`,
      personality: '外向'
    });
    await expect(
      service.search(authorId, workId, otherCharacter.id, {})
    ).rejects.toMatchObject({ status: 404 });
  });

  it('无匹配条件时返回空数组', async () => {
    const events = await service.search(authorId, workId, characterId, {});
    expect(events).toHaveLength(0);
  });
});

describe('CharacterMemoryQueryService.search 分页稳定', () => {
  it('相同 created_at 时按 id 稳定排序，连续两次查询结果一致', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      ids.push(await insertEvent({ summary: `同时刻事件 ${i}`, created_at: '2026-03-01T00:00:00.000Z' }));
    }

    const first = await service.search(authorId, workId, characterId, { limit: 50 });
    const second = await service.search(authorId, workId, characterId, { limit: 50 });

    const orderOf = (events: { id: string }[]) => events.map((e) => e.id);
    expect(orderOf(first)).toEqual(orderOf(second));
    expect(first).toHaveLength(5);
    // 倒序：created_at 相同则按 id 倒序，保证确定性
    expect(orderOf(first)).toEqual([...ids].sort().reverse());
  });
});
