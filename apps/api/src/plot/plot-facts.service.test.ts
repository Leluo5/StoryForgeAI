import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DataSource } from 'typeorm';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { PlotFactsService } from './plot-facts.service';
import { ChapterEntity } from '../database/chapter.entity';
import { VolumeEntity } from '../database/volume.entity';
import { CharacterEntity } from '../database/character.entity';
import { PlotFactEntity } from '../database/plot-fact.entity';
import { PlotFactEventEntity } from '../database/plot-fact-event.entity';

// M3c-6 T06 信息差服务单测（真实 PostgreSQL，设计 §4.3 / §6.2 验收 I-03–I-12）。
// 覆盖：矩阵按目标章截断重放（读者与角色状态）、体检 F-01–F-05 经服务层可检出、
// fact_id 过滤、事实归档后不报 F-03、作品 404。
// 角色为真实 characters 行：plot_fact_events.character_id 带 FK（RESTRICT，设计 §4.2），
// 虚构 id 会违反外键。

describe('PlotFactsService', () => {
  let fixture: WritingFixture;
  let service: PlotFactsService;
  let dataSource: DataSource;
  let chapters: ChapterEntity[];

  beforeEach(async () => {
    fixture = await createWritingFixture();
    dataSource = fixture.dataSource;
    service = new PlotFactsService(dataSource);
    chapters = await addChapters(6);
  });

  afterEach(async () => {
    await destroyWritingFixture(fixture);
  });

  /** 类型安全的数组索引访问（noUncheckedIndexedAccess） */
  function at<T>(array: T[], index: number): T {
    const item = array[index];
    if (item === undefined) throw new Error(`数组索引越界：${index}`);
    return item;
  }

  async function addChapters(count: number): Promise<ChapterEntity[]> {
    const volumeRepo = dataSource.getRepository(VolumeEntity);
    const chapterRepo = dataSource.getRepository(ChapterEntity);
    const volume = await volumeRepo.save(
      volumeRepo.create({
        id: crypto.randomUUID(),
        work_id: fixture.workId,
        title: '信息差测试卷',
        position: 1
      })
    );
    const list: ChapterEntity[] = [];
    for (let i = 0; i < count; i += 1) {
      const chapter = await chapterRepo.save(
        chapterRepo.create({
          id: crypto.randomUUID(),
          work_id: fixture.workId,
          volume_id: volume.id,
          title: `信息差章${i + 1}`,
          position: i,
          document: { type: 'doc', content: [] },
          version: 0,
          content_hash: 'x'
        })
      );
      list.push(chapter);
    }
    return list;
  }

  async function createCharacter(name: string): Promise<CharacterEntity> {
    const repo = dataSource.getRepository(CharacterEntity);
    return repo.save(
      repo.create({
        id: crypto.randomUUID(),
        work_id: fixture.workId,
        name,
        name_key: name.toLowerCase(),
        attributes: [],
        profile_overrides: {}
      })
    );
  }

  async function createFact(overrides: Partial<PlotFactEntity> = {}): Promise<PlotFactEntity> {
    const repo = dataSource.getRepository(PlotFactEntity);
    return repo.save(
      repo.create({
        id: crypto.randomUUID(),
        work_id: fixture.workId,
        title: '关键事实',
        summary: '',
        created_by: fixture.authorId,
        ...overrides
      })
    );
  }

  async function addEvent(
    factId: string,
    chapterId: string,
    eventType: string,
    characterId: string | null
  ): Promise<void> {
    const repo = dataSource.getRepository(PlotFactEventEntity);
    await repo.save(
      repo.create({
        id: crypto.randomUUID(),
        work_id: fixture.workId,
        fact_id: factId,
        chapter_id: chapterId,
        character_id: characterId,
        event_type: eventType,
        created_by: fixture.authorId,
        created_at: new Date()
      })
    );
  }

  /** 从作品级矩阵结果中取指定事实的一条 */
  async function factMatrix(factId: string, chapterId: string) {
    const list = await service.getMatrix(fixture.workId, fixture.authorId, chapterId);
    return list.find((m) => m.fact_id === factId);
  }

  it('矩阵：截至目标章返回读者与角色知识状态（I-05 状态回看）', async () => {
    const alice = await createCharacter('爱丽丝');
    const fact = await createFact();
    await addEvent(fact.id, at(chapters, 0).id, 'reader_learn', null);
    await addEvent(fact.id, at(chapters, 1).id, 'character_learn', alice.id);
    await addEvent(fact.id, at(chapters, 3).id, 'character_use', alice.id);

    // 截至第 2 章：读者已知、角色爱丽丝已知（同章知识事件先于 use）
    const matrix2 = await factMatrix(fact.id, at(chapters, 1).id);
    expect(matrix2).toBeDefined();
    expect(matrix2!.reader_knows).toBe(true);
    expect(matrix2!.characters).toContainEqual({
      character_id: alice.id,
      name: '爱丽丝',
      state: 'knows'
    });

    // 截至第 1 章：读者已知、角色尚无事件
    const matrix1 = await factMatrix(fact.id, at(chapters, 0).id);
    expect(matrix1!.reader_knows).toBe(true);
    expect(matrix1!.characters).toHaveLength(0);
  });

  it('矩阵：目标章之前角色遗忘 → 状态回退（I-05）', async () => {
    const bob = await createCharacter('鲍勃');
    const fact = await createFact();
    await addEvent(fact.id, at(chapters, 0).id, 'character_learn', bob.id);
    await addEvent(fact.id, at(chapters, 1).id, 'character_forget', bob.id);

    const matrix = await factMatrix(fact.id, at(chapters, 1).id);
    expect(matrix!.characters).toContainEqual({
      character_id: bob.id,
      name: '鲍勃',
      state: 'unaware'
    });
  });

  it('体检：角色使用未知事实检出 F-01（I-03）', async () => {
    const alice = await createCharacter('爱丽丝');
    const fact = await createFact();
    await addEvent(fact.id, at(chapters, 2).id, 'character_use', alice.id);
    await addEvent(fact.id, at(chapters, 4).id, 'character_learn', alice.id);

    const result = await service.checkup(fixture.workId, fixture.authorId);
    const f01 = result.issues.filter((i) => i.code === 'F-01');
    expect(f01).toHaveLength(1);
    expect(f01[0]!.severity).toBe('error');
    expect(f01[0]!.chapter_id).toBe(at(chapters, 2).id);
    expect(f01[0]!.character_id).toBe(alice.id);
    expect(f01[0]!.knowledge_state).toBe('unaware');
    expect(result.summary.errors).toBe(1);
  });

  it('体检：读者早于计划揭示检出 F-02（I-04）', async () => {
    const fact = await createFact({ planned_reveal_chapter_id: at(chapters, 4).id });
    await addEvent(fact.id, at(chapters, 1).id, 'reader_learn', null);

    const result = await service.checkup(fixture.workId, fixture.authorId);
    const f02 = result.issues.filter((i) => i.code === 'F-02');
    expect(f02).toHaveLength(1);
    expect(f02[0]!.severity).toBe('warning');
    expect(f02[0]!.chapter_id).toBe(at(chapters, 4).id);
    expect(f02[0]!.fact_id).toBe(fact.id);
  });

  it('体检：事实从未向读者揭示检出 F-03（info）', async () => {
    const fact = await createFact();
    const result = await service.checkup(fixture.workId, fixture.authorId);
    const f03 = result.issues.filter((i) => i.code === 'F-03');
    expect(f03).toHaveLength(1);
    expect(f03[0]!.severity).toBe('info');
    expect(f03[0]!.fact_id).toBe(fact.id);
  });

  it('体检：误信未纠正检出 F-04；误信后获知不报（I-10）', async () => {
    const alice = await createCharacter('爱丽丝');
    const factA = await createFact({ title: '未纠正' });
    await addEvent(factA.id, at(chapters, 0).id, 'character_false_belief', alice.id);
    const factB = await createFact({ title: '已纠正' });
    await addEvent(factB.id, at(chapters, 0).id, 'character_false_belief', alice.id);
    await addEvent(factB.id, at(chapters, 1).id, 'character_learn', alice.id);

    const result = await service.checkup(fixture.workId, fixture.authorId);
    const f04 = result.issues.filter((i) => i.code === 'F-04');
    expect(f04).toHaveLength(1);
    expect(f04[0]!.fact_id).toBe(factA.id);
    expect(f04[0]!.character_id).toBe(alice.id);
  });

  it('体检：戏剧反讽检出 F-05（读者已知、角色未知地使用事实）', async () => {
    const alice = await createCharacter('爱丽丝');
    const fact = await createFact();
    await addEvent(fact.id, at(chapters, 0).id, 'reader_learn', null);
    await addEvent(fact.id, at(chapters, 2).id, 'character_use', alice.id);

    const result = await service.checkup(fixture.workId, fixture.authorId);
    const f05 = result.issues.filter((i) => i.code === 'F-05');
    expect(f05).toHaveLength(1);
    expect(f05[0]!.severity).toBe('info');
    expect(f05[0]!.character_id).toBe(alice.id);
  });

  it('体检：fact_id 过滤只检单条', async () => {
    const alice = await createCharacter('爱丽丝');
    const factA = await createFact({ title: 'A' });
    const factB = await createFact({ title: 'B' });
    await addEvent(factA.id, at(chapters, 0).id, 'character_use', alice.id);
    await addEvent(factB.id, at(chapters, 0).id, 'character_use', alice.id);

    const all = await service.checkup(fixture.workId, fixture.authorId);
    expect(all.issues.filter((i) => i.code === 'F-01')).toHaveLength(2);

    const single = await service.checkup(fixture.workId, fixture.authorId, factA.id);
    expect(single.issues.every((i) => i.fact_id === factA.id)).toBe(true);
    expect(single.issues.filter((i) => i.code === 'F-01')).toHaveLength(1);
  });

  it('体检：archived 事实不报 F-03', async () => {
    await createFact({ status: 'archived' });
    const result = await service.checkup(fixture.workId, fixture.authorId);
    expect(result.issues.filter((i) => i.code === 'F-03')).toHaveLength(0);
  });

  it('不存在作品 → 404', async () => {
    await expect(
      service.getMatrix('00000000-0000-0000-0000-000000000000', fixture.authorId, at(chapters, 0).id)
    ).rejects.toThrow(NotFoundException);
  });

  // D4：单作品 50 条上限只计 active，归档不占额度（01-需求澄清 D4）
  it('上限：归档事实不占 50 条额度（D4）', async () => {
    for (let i = 0; i < 49; i += 1) {
      await createFact({ title: `在册事实${i}` });
    }
    await createFact({ title: '已归档一', status: 'archived' });
    await createFact({ title: '已归档二', status: 'archived' });

    const created = await service.create(fixture.workId, fixture.authorId, { title: '第 50 条' });
    expect(created.title).toBe('第 50 条');

    const error = await service
      .create(fixture.workId, fixture.authorId, { title: '第 51 条' })
      .catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({ code: 'PLOT_FACT_LIMIT' });
  });

  // T08：编辑器「本章信息差」侧栏依赖的本章事件查询（设计 §7.3），一次取回本章全部事实事件
  it('本章事件：只返回本章事件，跨章事件不混入', async () => {
    const alice = await createCharacter('爱丽丝');
    const factA = await createFact({ title: 'A' });
    const factB = await createFact({ title: 'B' });
    await addEvent(factA.id, at(chapters, 0).id, 'reader_learn', null);
    await addEvent(factA.id, at(chapters, 1).id, 'character_learn', alice.id);
    await addEvent(factB.id, at(chapters, 0).id, 'character_use', alice.id);

    const events = await service.listChapterEvents(fixture.workId, fixture.authorId, at(chapters, 0).id);
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.fact_id).sort()).toEqual([factA.id, factB.id].sort());
    expect(events.every((event) => event.chapter_id === at(chapters, 0).id)).toBe(true);
  });

  it('本章事件：章节不存在或跨作品 → 404', async () => {
    await expect(
      service.listChapterEvents(fixture.workId, fixture.authorId, '00000000-0000-0000-0000-000000000000')
    ).rejects.toThrow(NotFoundException);
  });
});