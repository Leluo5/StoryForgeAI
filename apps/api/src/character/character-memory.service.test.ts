import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createWritingFixture,
  destroyWritingFixture,
  type WritingFixture
} from '../../test/writing-fixture';
import { WorkService } from '../writing/work.service';
import { CharacterEntity } from '../database/character.entity';
import { CharacterMemoryEventEntity } from '../database/character-memory-event.entity';
import { AuditLogEntity } from '../database/audit-log.entity';
import { AuditService } from '../revision/audit.service';
import { CharacterMemoryService } from './character-memory.service';

// RA-2 T02 单测（真实 PG）：写入服务门禁 G1
// 覆盖：append-only 追加、同章同角色同摘要 409、软删除、审计事件、
//       非法 source 拒绝（生成内容不自动写记忆）、摘要 ≤200 字、作品/角色归属 404

let fixture: WritingFixture;
let service: CharacterMemoryService;
let authorId: string;
let workId: string;
let characterId: string;

beforeEach(async () => {
  fixture = await createWritingFixture();
  authorId = fixture.authorId;
  workId = fixture.workId;
  service = new CharacterMemoryService(fixture.dataSource, new AuditService(fixture.dataSource));
  const character = await fixture.dataSource.getRepository(CharacterEntity).save({
    id: randomUUID(),
    work_id: workId,
    name: '沈昭',
    name_key: `mem_${randomUUID().slice(0, 8)}`,
    personality: '谨慎内敛'
  });
  characterId = character.id;
});

afterEach(async () => {
  await destroyWritingFixture(fixture);
});

describe('CharacterMemoryService.append', () => {
  it('写入一条记忆事件并返回完整返回体', async () => {
    const event = await service.append(authorId, workId, characterId, {
      chapter_id: fixture.chapterId,
      event_type: 'experience',
      summary: '沈昭在雨夜救下受伤的邻居'
    });

    expect(event.work_id).toBe(workId);
    expect(event.character_id).toBe(characterId);
    expect(event.chapter_id).toBe(fixture.chapterId);
    expect(event.event_type).toBe('experience');
    expect(event.summary).toBe('沈昭在雨夜救下受伤的邻居');
    expect(event.source).toBe('author_confirmed');
    expect(event.source_ref).toBeNull();
    expect(event.occurred_at).toBeNull();
    expect(event.deleted_at).toBeNull();
    expect(event.created_by).toBe(authorId);
    expect(() => new Date(event.created_at).toISOString()).not.toThrow();
  });

  it('显式指定 source=import 与来源引用，保留 occurred_at', async () => {
    const occurredAt = '2026-03-04T12:00:00.000Z';
    const event = await service.append(authorId, workId, characterId, {
      event_type: 'told',
      summary: '被同伴告知旧巷里埋着一枚铜铃',
      source: 'import',
      source_ref: '导入批次 A-2026-03',
      occurred_at: occurredAt
    });

    expect(event.chapter_id).toBeNull();
    expect(event.source).toBe('import');
    expect(event.source_ref).toBe('导入批次 A-2026-03');
    expect(event.occurred_at).toBe(occurredAt);
  });

  it('同一章节同一角色同一摘要重复写入返回 409', async () => {
    const payload = {
      chapter_id: fixture.chapterId,
      event_type: 'experience' as const,
      summary: '沈昭在雨夜救下受伤的邻居'
    };
    await service.append(authorId, workId, characterId, payload);

    await expect(service.append(authorId, workId, characterId, payload)).rejects.toMatchObject({
      status: 409
    });
  });

  it('不同章节或不同摘要不触发去重', async () => {
    await service.append(authorId, workId, characterId, {
      chapter_id: fixture.chapterId,
      event_type: 'experience',
      summary: '沈昭在雨夜救下受伤的邻居'
    });
    const other = await service.append(authorId, workId, characterId, {
      chapter_id: fixture.chapterId,
      event_type: 'experience',
      summary: '沈昭在雨夜救下受伤的邻居（第二次记录）'
    });
    expect(other.id).not.toBe(characterId);
  });

  it('拒绝非作者确认来源（生成内容 / AI 候选不得直接写记忆）', async () => {
    await expect(
      service.append(authorId, workId, characterId, {
        event_type: 'experience',
        summary: '模型推衍出的角色经历',
        source: 'ai_inferred' as never
      })
    ).rejects.toMatchObject({ status: 400 });

    const rows = await fixture.dataSource
      .getRepository(CharacterMemoryEventEntity)
      .find({ where: { work_id: workId } });
    expect(rows).toHaveLength(0);
  });

  it('摘要超过 200 字时拒绝并提示拆分', async () => {
    const error: unknown = await service.append(authorId, workId, characterId, {
      event_type: 'experience',
      summary: '长'.repeat(201)
    }).catch((thrown) => thrown);

    expect(error).toMatchObject({ status: 400 });
    expect(String((error as { message?: unknown }).message ?? '')).toContain('拆分');
  });

  it('写入后记录 memory_appended 审计事件（可回答谁在何时写了哪条记忆）', async () => {
    const event = await service.append(authorId, workId, characterId, {
      event_type: 'decision',
      summary: '沈昭决定离开旧巷'
    });

    const logs = await fixture.dataSource
      .getRepository(AuditLogEntity)
      .createQueryBuilder('audit')
      .where('audit.action = :action', { action: 'memory_appended' })
      .andWhere("audit.detail->>'work_id' = :workId", { workId })
      .getMany();

    expect(logs).toHaveLength(1);
    const appended = logs[0]!;
    expect(appended.actor_id).toBe(authorId);
    expect(appended.target_type).toBe('character_memory_event');
    expect(appended.target_id).toBe(event.id);
    expect(appended.detail).toMatchObject({
      work_id: workId,
      character_id: characterId,
      event_type: 'decision'
    });
  });
});

describe('CharacterMemoryService.softDelete', () => {
  it('软删除写 deleted_at，事件行保留（append-only 不物理删）', async () => {
    const event = await service.append(authorId, workId, characterId, {
      event_type: 'experience',
      summary: '沈昭在雨夜救下受伤的邻居'
    });

    const deleted = await service.softDelete(authorId, workId, characterId, event.id);

    expect(deleted.deleted_at).not.toBeNull();
    const row = await fixture.dataSource
      .getRepository(CharacterMemoryEventEntity)
      .findOneBy({ id: event.id });
    expect(row).not.toBeNull();
    expect(row?.summary).toBe('沈昭在雨夜救下受伤的邻居');
    expect(row?.deleted_at).not.toBeNull();
  });

  it('重复软删除返回 404', async () => {
    const event = await service.append(authorId, workId, characterId, {
      event_type: 'experience',
      summary: '沈昭在雨夜救下受伤的邻居'
    });
    await service.softDelete(authorId, workId, characterId, event.id);

    await expect(service.softDelete(authorId, workId, characterId, event.id)).rejects.toMatchObject({
      status: 404
    });
  });

  it('删除后记录 memory_deleted 审计事件', async () => {
    const event = await service.append(authorId, workId, characterId, {
      event_type: 'experience',
      summary: '沈昭在雨夜救下受伤的邻居'
    });
    await service.softDelete(authorId, workId, characterId, event.id);

    const logs = await fixture.dataSource
      .getRepository(AuditLogEntity)
      .createQueryBuilder('audit')
      .where('audit.action = :action', { action: 'memory_deleted' })
      .andWhere("audit.detail->>'work_id' = :workId", { workId })
      .getMany();

    expect(logs).toHaveLength(1);
    expect(logs[0]!.actor_id).toBe(authorId);
    expect(logs[0]!.target_id).toBe(event.id);
  });

  it('修订用新事件 + 软删除旧事件，旧摘要不被改写', async () => {
    const old = await service.append(authorId, workId, characterId, {
      chapter_id: fixture.chapterId,
      event_type: 'experience',
      summary: '沈昭在雨夜救下邻居（初稿）'
    });
    const revised = await service.append(authorId, workId, characterId, {
      chapter_id: fixture.chapterId,
      event_type: 'experience',
      summary: '沈昭在雨夜救下邻居（修订）'
    });
    await service.softDelete(authorId, workId, characterId, old.id);

    const rows = await fixture.dataSource
      .getRepository(CharacterMemoryEventEntity)
      .find({ where: { work_id: workId, character_id: characterId } });

    expect(rows).toHaveLength(2);
    const oldRow = rows.find((row) => row.id === old.id)!;
    const newRow = rows.find((row) => row.id === revised.id)!;
    expect(oldRow.summary).toBe('沈昭在雨夜救下邻居（初稿）');
    expect(oldRow.deleted_at).not.toBeNull();
    expect(newRow.deleted_at).toBeNull();
  });

  it('已软删除的摘要不阻塞同一事件重新追加', async () => {
    const payload = {
      chapter_id: fixture.chapterId,
      event_type: 'experience' as const,
      summary: '沈昭在雨夜救下邻居（初稿）'
    };
    const first = await service.append(authorId, workId, characterId, payload);
    await service.softDelete(authorId, workId, characterId, first.id);

    const reappended = await service.append(authorId, workId, characterId, payload);
    expect(reappended.id).not.toBe(first.id);
    expect(reappended.deleted_at).toBeNull();
  });
});

describe('CharacterMemoryService 归属校验', () => {
  it('非本人作品返回 404', async () => {
    await expect(
      service.append(fixture.otherAuthorId, workId, characterId, {
        event_type: 'experience',
        summary: '沈昭在雨夜救下邻居'
      })
    ).rejects.toMatchObject({ status: 404 });
  });

  it('角色不属于该作品时返回 404，且跨作品数据不互通', async () => {
    const otherWork = await new WorkService(fixture.dataSource).create(authorId, {
      title: '另一部作品',
      description: '用于跨作品隔离测试'
    });
    const otherCharacter = await fixture.dataSource.getRepository(CharacterEntity).save({
      id: randomUUID(),
      work_id: otherWork.work.id,
      name: '林澈',
      name_key: `mem_${randomUUID().slice(0, 8)}`,
      personality: '外向'
    });

    await expect(
      service.append(authorId, workId, otherCharacter.id, {
        event_type: 'experience',
        summary: '林澈在本作的第一段经历'
      })
    ).rejects.toMatchObject({ status: 404 });

    // 用另一部作品的角色 id 删除本作品记忆 → 404
    await expect(
      service.softDelete(authorId, workId, otherCharacter.id, randomUUID())
    ).rejects.toMatchObject({ status: 404 });

    const rows = await fixture.dataSource
      .getRepository(CharacterMemoryEventEntity)
      .find({ where: { character_id: otherCharacter.id } });
    expect(rows).toHaveLength(0);
  });
});
