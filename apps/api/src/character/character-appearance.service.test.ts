import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { DataSource } from 'typeorm';
import { ChapterCharacterAppearanceEntity } from '../database/chapter-character-appearance.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { CharacterEntity } from '../database/character.entity';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { CharacterAppearanceService } from './character-appearance.service';

// RA-4 T07 出场表与 cast 投影单测（真实 PostgreSQL）
// 真源：技术方案 §3.3、任务规划 T07、门禁 G3
describe('CharacterAppearanceService (真实 PostgreSQL)', () => {
  let fixture: WritingFixture;
  let dataSource: DataSource;
  let service: CharacterAppearanceService;

  beforeEach(async () => {
    fixture = await createWritingFixture();
    dataSource = fixture.dataSource;
    service = new CharacterAppearanceService(dataSource);
  });

  afterAll(async () => {
    if (fixture) await destroyWritingFixture(fixture);
  });

  async function createCharacter(name: string, workId = fixture.workId): Promise<string> {
    const repo = dataSource.getRepository(CharacterEntity);
    const saved = await repo.save(
      repo.create({
        id: randomUUID(),
        work_id: workId,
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

  it('records an appearance once and rejects duplicate marks with 409', async () => {
    const characterId = await createCharacter('林砚');

    const first = await service.recordAppearance(fixture.authorId, fixture.workId, fixture.chapterId, {
      character_id: characterId,
      source: 'manual'
    });
    expect(first.created).toBe(true);

    await expect(
      service.recordAppearance(fixture.authorId, fixture.workId, fixture.chapterId, {
        character_id: characterId,
        source: 'manual'
      })
    ).rejects.toMatchObject({ status: 409 });

    const rows = await dataSource
      .getRepository(ChapterCharacterAppearanceEntity)
      .find({ where: { chapter_id: fixture.chapterId } });
    expect(rows).toHaveLength(1);
  });

  it('keeps the three sources traceable and forces manual confidence to 1', async () => {
    const manualId = await createCharacter('手动角色');
    const markId = await createCharacter('标记角色');
    const anchorId = await createCharacter('锚点角色');

    await service.recordAppearance(fixture.authorId, fixture.workId, fixture.chapterId, {
      character_id: manualId,
      source: 'manual',
      confidence: 0.3
    });
    await service.recordAppearance(fixture.authorId, fixture.workId, fixture.chapterId, {
      character_id: markId,
      source: 'roleMark',
      confidence: 0.8
    });
    await service.recordAppearance(fixture.authorId, fixture.workId, fixture.chapterId, {
      character_id: anchorId,
      source: 'anchor',
      confidence: 0.6
    });

    const cast = await service.listCast(fixture.authorId, fixture.workId, fixture.chapterId);
    expect(cast.entries.map((entry) => entry.source)).toEqual(['manual', 'roleMark', 'anchor']);
    // 手动来源忽略传入置信度，固定为 1
    expect(cast.entries.find((entry) => entry.character_id === manualId)?.confidence).toBe(1);
  });

  it('orders cast by confidence desc then by name for stable output', async () => {
    const aId = await createCharacter('阿乙');
    const bId = await createCharacter('阿甲');
    const cId = await createCharacter('丙');

    await service.recordAppearance(fixture.authorId, fixture.workId, fixture.chapterId, {
      character_id: aId,
      source: 'roleMark',
      confidence: 0.5
    });
    await service.recordAppearance(fixture.authorId, fixture.workId, fixture.chapterId, {
      character_id: bId,
      source: 'roleMark',
      confidence: 0.5
    });
    await service.recordAppearance(fixture.authorId, fixture.workId, fixture.chapterId, {
      character_id: cId,
      source: 'roleMark',
      confidence: 0.9
    });

    const cast = await service.listCast(fixture.authorId, fixture.workId, fixture.chapterId);
    expect(cast.entries.map((entry) => entry.name)).toEqual(['丙', '阿甲', '阿乙']);
  });

  it('drops invalidated appearances from cast and resurrects them on re-mark', async () => {
    const characterId = await createCharacter('林砚');
    await service.recordAppearance(fixture.authorId, fixture.workId, fixture.chapterId, {
      character_id: characterId,
      source: 'roleMark',
      confidence: 0.7
    });

    const affected = await service.invalidateChapterAppearances(fixture.workId, fixture.chapterId);
    expect(affected).toBe(1);

    const afterInvalidate = await service.listCast(fixture.authorId, fixture.workId, fixture.chapterId);
    expect(afterInvalidate.entries).toHaveLength(0);

    // 软失效行仍占联合唯一槽位：再次标记应复活而非新建
    const again = await service.recordAppearance(fixture.authorId, fixture.workId, fixture.chapterId, {
      character_id: characterId,
      source: 'anchor',
      confidence: 0.4
    });
    expect(again.created).toBe(false);

    const rows = await dataSource
      .getRepository(ChapterCharacterAppearanceEntity)
      .find({ where: { chapter_id: fixture.chapterId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.source).toBe('anchor');

    const restored = await service.listCast(fixture.authorId, fixture.workId, fixture.chapterId);
    expect(restored.entries).toHaveLength(1);
    expect(restored.entries[0]!.source).toBe('anchor');
  });

  it('rejects cross-work characters and chapters with 404', async () => {
    // 同一作者的另一作品：用于校验「角色/章节不属于该作品」
    const otherWork = await new (await import('../writing/work.service')).WorkService(dataSource).create(
      fixture.authorId,
      { title: '另一作品', description: '' }
    );
    const foreignCharacter = await createCharacter('外来角色', otherWork.work.id);

    await expect(
      service.recordAppearance(fixture.authorId, fixture.workId, fixture.chapterId, {
        character_id: foreignCharacter
      })
    ).rejects.toMatchObject({ status: 404 });

    await expect(
      service.listCast(fixture.authorId, fixture.workId, otherWork.first_chapter_id)
    ).rejects.toMatchObject({ status: 404 });

    // 他人作品：作品归属校验 404
    await expect(
      service.listCast(fixture.otherAuthorId, fixture.workId, fixture.chapterId)
    ).rejects.toMatchObject({ status: 404 });
  });

  it('W20 最近出场：按章序倒序取最近 5 章，跨作品 404', async () => {
    const characterId = await createCharacter('林砚');
    const chapterRepo = dataSource.getRepository(ChapterEntity);
    const makeChapter = async (title: string, position: number) =>
      chapterRepo.save(chapterRepo.create({
        id: randomUUID(),
        work_id: fixture.workId,
        volume_id: fixture.volumeId,
        title,
        position,
        document: { type: 'doc', content: [] },
        version: 0,
        content_hash: '0'.repeat(64),
        stage: 'draft',
        word_target: 0,
        last_edited_at: null,
        search_text: '',
        stage_updated_at: null
      }));

    const second = await makeChapter('第二章', 2);
    const third = await makeChapter('第三章', 3);
    await service.recordAppearance(fixture.authorId, fixture.workId, fixture.chapterId, { character_id: characterId, source: 'manual' });
    await service.recordAppearance(fixture.authorId, fixture.workId, second.id, { character_id: characterId, source: 'roleMark' });
    await service.recordAppearance(fixture.authorId, fixture.workId, third.id, { character_id: characterId, source: 'anchor' });

    const result = await service.listRecentAppearances(fixture.authorId, fixture.workId, characterId);
    expect(result.character_id).toBe(characterId);
    expect(result.items.map((item) => item.chapter_title)).toEqual(['第三章', '第二章', expect.any(String)]);
    expect(result.items[0]?.source).toBe('anchor');
    expect(result.items.length).toBeLessThanOrEqual(5);

    await expect(
      service.listRecentAppearances(fixture.otherAuthorId, fixture.workId, characterId)
    ).rejects.toMatchObject({ status: 404 });
  });
});
