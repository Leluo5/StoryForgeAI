import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { ChapterEntity } from '../database/chapter.entity';
import { CharacterEntity } from '../database/character.entity';
import { CharacterRelationTypeEntity } from '../database/character-relation-type.entity';
import { seedCharacterRelationTypes } from '../database/character-relation-type.seed';
import { CharacterRelationService, CharacterRelationTypeService } from './character-relation.service';
import { StructureService } from '../writing/structure.service';

// RA-4 T06 关系时序单测（真实 PostgreSQL）
// 真源：技术方案 §3.2、任务规划 T06、门禁 G3
describe('CharacterRelationService 关系时序 (真实 PostgreSQL)', () => {
  let fixture: WritingFixture;
  let relationService: CharacterRelationService;
  let typeId: string;
  let characterA: string;
  let characterB: string;
  let originalFlag: boolean;

  beforeEach(async () => {
    fixture = await createWritingFixture();
    originalFlag = (await import('../config/env')).env.CHARACTER_TEMPORAL_RELATIONS;
    (await import('../config/env')).env.CHARACTER_TEMPORAL_RELATIONS = true;

    const auditMock = { record: vi.fn() };
    const typeService = new CharacterRelationTypeService(fixture.dataSource, auditMock as never);
    relationService = new CharacterRelationService(
      fixture.dataSource,
      auditMock as never,
      typeService
    );
    await seedCharacterRelationTypes(
      {
        query: (sql: string, params?: unknown[]) => fixture.dataSource.query(sql, params)
      } as never,
      fixture.workId
    );
    const type = await fixture.dataSource
      .getRepository(CharacterRelationTypeEntity)
      .findOneByOrFail({ work_id: fixture.workId, code: 'emotion_close_friend' });
    typeId = type.id;

    characterA = await createCharacter('林砚');
    characterB = await createCharacter('沈昭');
  });

  afterEach(async () => {
    (await import('../config/env')).env.CHARACTER_TEMPORAL_RELATIONS = originalFlag;
    await destroyWritingFixture(fixture);
  });

  async function createCharacter(name: string): Promise<string> {
    const repo = fixture.dataSource.getRepository(CharacterEntity);
    const saved = await repo.save(
      repo.create({
        id: randomUUID(),
        work_id: fixture.workId,
        name,
        name_key: name,
        personality: '',
        experience: '',
        attributes: [],
        status: 'active',
        origin: 'manual',
        version: 1
      })
    );
    return saved.id;
  }

  /** 把首章 position 固定为 5，便于区间断言 */
  async function pinChapterPosition(position = 5): Promise<void> {
    await fixture.dataSource
      .getRepository(ChapterEntity)
      .update({ id: fixture.chapterId }, { position });
  }

  it('rejects overlapping ranges with 409 and reports the existing record id', async () => {
    const first = await relationService.createTemporal(fixture.authorId, fixture.workId, characterA, {
      target_id: characterB,
      type_id: typeId,
      valid_from_position: 1,
      valid_to_position: 5
    });

    await expect(
      relationService.createTemporal(fixture.authorId, fixture.workId, characterA, {
        target_id: characterB,
        type_id: typeId,
        valid_from_position: 3,
        valid_to_position: 7
      })
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'RELATION_RANGE_OVERLAP' }
    });

    // 冲突详情需带既有记录 id
    await relationService
      .createTemporal(fixture.authorId, fixture.workId, characterA, {
        target_id: characterB,
        type_id: typeId,
        valid_from_position: 3,
        valid_to_position: 7
      })
      .catch((error: ConflictException) => {
        const details = error.getResponse() as { details: { conflicts: Array<{ id: string }> } };
        expect(details.details.conflicts.map((item) => item.id)).toContain(first.id);
      });
  });

  it('allows adjacent non-overlapping ranges and treats empty bounds as open-ended', async () => {
    const first = await relationService.createTemporal(fixture.authorId, fixture.workId, characterA, {
      target_id: characterB,
      type_id: typeId,
      valid_from_position: 1,
      valid_to_position: 5
    });
    // [5,∞) 与 [1,5) 相邻不相交
    const second = await relationService.createTemporal(fixture.authorId, fixture.workId, characterA, {
      target_id: characterB,
      type_id: typeId,
      valid_from_position: 5,
      valid_to_position: null
    });
    expect(first.id).not.toBe(second.id);

    const bookView = await relationService.listTemporal(fixture.authorId, fixture.workId, characterA);
    expect(bookView).toHaveLength(2);
  });

  it('filters the current chapter view by valid_range and keeps the whole-book view complete', async () => {
    await pinChapterPosition(5);
    // [1,5) 在 position 5 已结束（半开区间不含上界）
    await relationService.createTemporal(fixture.authorId, fixture.workId, characterA, {
      target_id: characterB,
      type_id: typeId,
      valid_from_position: 1,
      valid_to_position: 5
    });
    // [5,∞) 在 position 5 生效
    await relationService.createTemporal(fixture.authorId, fixture.workId, characterA, {
      target_id: characterB,
      type_id: typeId,
      valid_from_position: 5,
      valid_to_position: null
    });

    const chapterView = await relationService.listTemporal(
      fixture.authorId,
      fixture.workId,
      characterA,
      fixture.chapterId
    );
    expect(chapterView).toHaveLength(1);
    expect(chapterView[0]!.valid_from_position).toBe(5);

    const bookView = await relationService.listTemporal(fixture.authorId, fixture.workId, characterA);
    expect(bookView).toHaveLength(2);
  });

  it('ignores ranges entirely when the flag is off', async () => {
    await pinChapterPosition(5);
    await relationService.createTemporal(fixture.authorId, fixture.workId, characterA, {
      target_id: characterB,
      type_id: typeId,
      valid_from_position: 1,
      valid_to_position: 5
    });

    (await import('../config/env')).env.CHARACTER_TEMPORAL_RELATIONS = false;
    const chapterView = await relationService.listTemporal(
      fixture.authorId,
      fixture.workId,
      characterA,
      fixture.chapterId
    );
    // 开关关闭：忽略区间，返回全书视图
    expect(chapterView).toHaveLength(1);
    expect(chapterView[0]!.valid_range).not.toBeNull();
  });

  it('patches the end position and rejects a patch that overlaps an existing range', async () => {
    const first = await relationService.createTemporal(fixture.authorId, fixture.workId, characterA, {
      target_id: characterB,
      type_id: typeId,
      valid_from_position: 1,
      valid_to_position: 10
    });
    const second = await relationService.createTemporal(fixture.authorId, fixture.workId, characterA, {
      target_id: characterB,
      type_id: typeId,
      valid_from_position: 10,
      valid_to_position: null
    });

    // 收窄 [1,10) → [1,8)：不重叠，成功
    const patched = await relationService.patchTemporal(
      fixture.authorId,
      fixture.workId,
      characterA,
      first.id,
      { valid_to_position: 8, change_reason: '关系破裂' }
    );
    expect(patched.valid_to_position).toBe(8);
    expect(patched.change_reason).toBe('关系破裂');

    // 再扩展到 [1,12)：与 [10,∞) 重叠 → 409
    await expect(
      relationService.patchTemporal(fixture.authorId, fixture.workId, characterA, first.id, {
        valid_to_position: 12
      })
    ).rejects.toMatchObject({ status: 409 });

    // 起始晚于结束 → 400
    await expect(
      relationService.patchTemporal(fixture.authorId, fixture.workId, characterA, second.id, {
        valid_to_position: 2
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('blocks chapter reorder while temporal relations exist', async () => {
    await relationService.createTemporal(fixture.authorId, fixture.workId, characterA, {
      target_id: characterB,
      type_id: typeId,
      valid_from_position: 1,
      valid_to_position: 5
    });

    const structure = new StructureService(fixture.dataSource);
    await expect(
      structure.reorderChapters(fixture.authorId, fixture.workId, fixture.volumeId, [
        fixture.chapterId
      ])
    ).rejects.toMatchObject({
      status: 400,
      response: { code: 'TEMPORAL_RELATIONS_LOCK_REORDER' }
    });
  });
});
