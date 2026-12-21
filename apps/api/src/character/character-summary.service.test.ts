import { NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { CharacterAppearanceService } from './character-appearance.service';
import { CharacterService } from './character.service';
import { CharacterSummaryService } from './character-summary.service';
import { ChapterEntity } from '../database/chapter.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { CharacterRelationTypeEntity } from '../database/character-relation-type.entity';

// 右栏角色就地卡摘要（工作台壳层-卷UI1-右侧面板 §4.2）
// 覆盖：身份 + 关系一跳（出/入双向）+ 最近出场（章序倒序）；跨作者/跨作品 404。
let fixture: WritingFixture;
let characters: CharacterService;
let summary: CharacterSummaryService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  characters = new CharacterService(fixture.dataSource, { record: async () => undefined } as never);
  summary = new CharacterSummaryService(
    characters,
    new CharacterAppearanceService(fixture.dataSource),
    fixture.dataSource
  );
});

afterEach(() => destroyWritingFixture(fixture));

async function createCharacter(name: string) {
  return characters.create(fixture.authorId, fixture.workId, { name, identity: `${name}身份` });
}

async function createSecondChapter(): Promise<string> {
  const repo = fixture.dataSource.getRepository(ChapterEntity);
  const saved = await repo.save(
    repo.create({
      id: randomUUID(),
      work_id: fixture.workId,
      volume_id: fixture.volumeId,
      title: '第二章',
      position: 2,
      document: { type: 'doc', content: [] },
      content_hash: '0'.repeat(64)
    })
  );
  return saved.id;
}

describe('CharacterSummaryService · 右栏角色卡摘要', () => {
  it('返回身份、关系一跳与按章序倒序的最近出场', async () => {
    const focus = await createCharacter('林昭');
    const ally = await createCharacter('苏晚');
    const rival = await createCharacter('裴烬');
    const secondChapterId = await createSecondChapter();

    const typeRepo = fixture.dataSource.getRepository(CharacterRelationTypeEntity);
    const relationType = await typeRepo.save(
      typeRepo.create({
        id: randomUUID(),
        work_id: fixture.workId,
        code: 'master',
        label: '师徒',
        group_key: 'social',
        group_label: '社会',
        directed: true,
        reverse_label: '弟子'
      })
    );
    const relationRepo = fixture.dataSource.getRepository(CharacterRelationEntity);
    await relationRepo.save([
      relationRepo.create({
        id: randomUUID(),
        work_id: fixture.workId,
        source_id: focus.id,
        target_id: ally.id,
        type_id: relationType.id,
        directed: true,
        pair_key: `${focus.id}:${ally.id}`,
        label: '挚友',
        reverse_label: '挚友',
        color: '#123456',
        line_style: 'solid',
        tag: '核心',
        origin: 'manual'
      }),
      relationRepo.create({
        id: randomUUID(),
        work_id: fixture.workId,
        source_id: rival.id,
        target_id: focus.id,
        type_id: relationType.id,
        directed: true,
        pair_key: `${rival.id}:${focus.id}`,
        label: '宿敌',
        reverse_label: '宿敌',
        color: '#654321',
        line_style: 'dashed',
        tag: '冲突',
        origin: 'manual'
      })
    ]);

    const appearances = new CharacterAppearanceService(fixture.dataSource);
    await appearances.recordAppearance(fixture.authorId, fixture.workId, fixture.chapterId, {
      character_id: focus.id,
      source: 'manual'
    });
    await appearances.recordAppearance(fixture.authorId, fixture.workId, secondChapterId, {
      character_id: focus.id,
      source: 'anchor'
    });

    const result = await summary.summary(fixture.authorId, fixture.workId, focus.id);
    expect(result.character.id).toBe(focus.id);
    expect(result.character.identity).toBe('林昭身份');
    expect(result.relations).toHaveLength(2);
    expect(result.relations.map((relation) => relation.tag).sort()).toEqual(['冲突', '核心'].sort());
    expect(result.recent_appearances.character_id).toBe(focus.id);
    expect(result.recent_appearances.items.map((item) => item.chapter_title)).toEqual([
      '第二章',
      '第一章'
    ]);
    expect(result.recent_appearances.items.map((item) => item.source)).toEqual(['anchor', 'manual']);
  });

  it('跨作者读取返回 404，不泄露他人作品角色', async () => {
    const focus = await createCharacter('林昭');
    await expect(
      summary.summary(fixture.otherAuthorId, fixture.workId, focus.id)
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('不存在角色返回 404', async () => {
    await expect(
      summary.summary(fixture.authorId, fixture.workId, randomUUID())
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
