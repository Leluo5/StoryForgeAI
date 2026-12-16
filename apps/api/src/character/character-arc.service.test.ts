import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { CharacterEntity } from '../database/character.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { VolumeEntity } from '../database/volume.entity';
import { CharacterArcService } from './character-arc.service';
import { CharacterGrowthService } from './character-growth.service';

// M3c-6 T15 角色弧光服务单测（真实 PostgreSQL；角色弧光绑定设计 §6.1–§6.5、A-01–A-05）。
// 覆盖：默认五阶段、单 active 409、阶段整表替换（交换 position 不触发唯一约束）、
// 删除有活跃事件的阶段 409、归档同事务解绑事件、成长事件阶段绑定校验、
// 体检 A-01/A-02/A-03/A-04/A-05 汇总、作品/角色/弧光归属 404。

describe('CharacterArcService', () => {
  let fixture: WritingFixture;
  let dataSource: DataSource;
  let service: CharacterArcService;
  let growth: CharacterGrowthService;
  let auditMock: { record: ReturnType<typeof vi.fn> };
  let chapters: ChapterEntity[];

  beforeEach(async () => {
    fixture = await createWritingFixture();
    dataSource = fixture.dataSource;
    auditMock = { record: vi.fn() };
    service = new CharacterArcService(dataSource, auditMock as never);
    growth = new CharacterGrowthService(dataSource, auditMock as never);
    chapters = await addChapters(6);
  });

  afterEach(() => destroyWritingFixture(fixture));

  function at<T>(array: T[], index: number): T {
    const item = array[index];
    if (item === undefined) throw new Error(`数组索引越界：${index}`);
    return item;
  }

  async function addChapters(count: number): Promise<ChapterEntity[]> {
    const volumeRepo = dataSource.getRepository(VolumeEntity);
    const chapterRepo = dataSource.getRepository(ChapterEntity);
    const volume = await volumeRepo.save(
      volumeRepo.create({ id: randomUUID(), work_id: fixture.workId, title: '弧光测试卷', position: 2 })
    );
    const list: ChapterEntity[] = [];
    for (let i = 0; i < count; i += 1) {
      list.push(
        await chapterRepo.save(
          chapterRepo.create({
            id: randomUUID(),
            work_id: fixture.workId,
            volume_id: volume.id,
            title: `弧光章${i + 1}`,
            position: i,
            document: { type: 'doc', content: [] },
            version: 0,
            content_hash: 'x'
          })
        )
      );
    }
    return list;
  }

  async function createCharacter(name: string): Promise<string> {
    const repo = dataSource.getRepository(CharacterEntity);
    const entity = repo.create({
      id: randomUUID(),
      work_id: fixture.workId,
      name,
      name_key: name.toLowerCase(),
      identity: null,
      age: 20,
      gender: '男',
      personality: '',
      experience: '',
      country_region: null,
      faith: null,
      faction: null,
      race: null,
      occupation: null,
      age_band: 'young',
      attributes: [],
      avatar_asset_id: null,
      status: 'active',
      merged_into_id: null,
      archived_at: null,
      archived_by: null,
      origin: 'manual',
      version: 1
    });
    return (await repo.save(entity)).id;
  }

  async function createArc(characterId: string, name = '林远·从复仇到守护') {
    return service.create(fixture.authorId, fixture.workId, characterId, { name, description: '' });
  }

  it('新建弧光默认五阶段且 status active；重复 active 409', async () => {
    const characterId = await createCharacter('林远');
    const arc = await createArc(characterId);
    expect(arc.status).toBe('active');
    expect(arc.stages.map((stage) => stage.name)).toEqual(['起点', '转折', '低谷', '觉醒', '终局']);
    expect(arc.stages.map((stage) => stage.position)).toEqual([1, 2, 3, 4, 5]);
    expect(auditMock.record).toHaveBeenCalledWith(
      fixture.authorId,
      'character_arc_create',
      'character_arc',
      arc.id,
      expect.objectContaining({ character_id: characterId }),
      fixture.workId,
      expect.anything()
    );

    await expect(createArc(characterId, '第二条')).rejects.toMatchObject({
      response: { code: 'CHARACTER_ARC_ALREADY_ACTIVE' }
    });
  });

  it('新建时传入 4 个阶段按顺序赋 position 并保留说明', async () => {
    const characterId = await createCharacter('林远');
    const arc = await service.create(fixture.authorId, fixture.workId, characterId, {
      name: '四阶段弧光',
      description: '',
      stages: [
        { name: '开端', description: 'a' },
        { name: '变化', description: '' },
        { name: '危机', description: '' },
        { name: '收束', description: '' }
      ]
    });
    expect(arc.stages.map((stage) => stage.position)).toEqual([1, 2, 3, 4]);
    expect(arc.stages[0]!.description).toBe('a');
    expect(arc.stages[0]!.name).toBe('开端');
  });

  it('替换阶段：交换 position 不冲突且保留事件绑定；删除有活跃事件的阶段 409', async () => {
    const characterId = await createCharacter('林远');
    const arc = await createArc(characterId);
    const [start, turn, low, awake, end] = arc.stages;
    const bound = await growth.create(fixture.authorId, fixture.workId, characterId, {
      title: '转折点',
      arc_stage_id: turn!.id
    });

    const swapped = await service.replaceStages(fixture.authorId, fixture.workId, arc.id, {
      stages: [
        { id: turn!.id, name: '转折', description: '' },
        { id: start!.id, name: '起点', description: '' },
        { id: low!.id, name: '低谷', description: '' },
        { id: awake!.id, name: '觉醒', description: '' },
        { id: end!.id, name: '终局', description: '' }
      ]
    });
    expect(swapped.arc.stages.map((stage) => stage.id)).toEqual([
      turn!.id,
      start!.id,
      low!.id,
      awake!.id,
      end!.id
    ]);
    expect(swapped.arc.stages.map((stage) => stage.position)).toEqual([1, 2, 3, 4, 5]);
    const detail = await service.detail(fixture.authorId, fixture.workId, arc.id);
    expect(detail.events.map((item) => item.id)).toEqual([bound.event.id]);

    await expect(
      service.replaceStages(fixture.authorId, fixture.workId, arc.id, {
        stages: [
          { id: start!.id, name: '起点', description: '' },
          { id: low!.id, name: '低谷', description: '' },
          { id: end!.id, name: '终局', description: '' }
        ]
      })
    ).rejects.toMatchObject({ response: { code: 'ARC_STAGE_IN_USE' } });

    // 删除无事件的阶段可以成功，并可新增阶段
    const trimmed = await service.replaceStages(fixture.authorId, fixture.workId, arc.id, {
      stages: [
        { id: turn!.id, name: '转折', description: '' },
        { id: start!.id, name: '起点', description: '' },
        { name: '新阶段', description: '' }
      ]
    });
    expect(trimmed.arc.stages).toHaveLength(3);
    expect(trimmed.arc.stages[2]!.name).toBe('新阶段');
  });

  it('归档弧光：同事务解绑成长事件，阶段保留；归档后再改或替换阶段 409', async () => {
    const characterId = await createCharacter('林远');
    const arc = await createArc(characterId);
    const stage = at(arc.stages, 1);
    const created = await growth.create(fixture.authorId, fixture.workId, characterId, {
      title: '觉醒前夜',
      arc_stage_id: stage.id
    });
    expect(created.event.arc_stage_id).toBe(stage.id);

    const archived = await service.update(fixture.authorId, fixture.workId, arc.id, { status: 'archived' });
    expect(archived.status).toBe('archived');
    expect(archived.stages).toHaveLength(5);
    const detail = await service.detail(fixture.authorId, fixture.workId, arc.id);
    expect(detail.events).toHaveLength(0);
    // 事件本身保留，只解绑阶段
    const events = await growth.list(fixture.authorId, fixture.workId, characterId);
    expect(events).toHaveLength(1);
    expect(events[0]!.arc_stage_id).toBeNull();

    await expect(
      service.update(fixture.authorId, fixture.workId, arc.id, { name: '改名' })
    ).rejects.toMatchObject({ response: { code: 'CHARACTER_ARC_ARCHIVED' } });
    await expect(
      service.replaceStages(fixture.authorId, fixture.workId, arc.id, {
        stages: [
          { name: '甲', description: '' },
          { name: '乙', description: '' },
          { name: '丙', description: '' }
        ]
      })
    ).rejects.toMatchObject({ response: { code: 'CHARACTER_ARC_ARCHIVED' } });

    // 归档后可再建一条 active 弧光
    const second = await createArc(characterId, '第二条弧光');
    expect(second.status).toBe('active');
    const list = await service.list(fixture.authorId, fixture.workId, characterId);
    expect(list.map((item) => item.status).sort()).toEqual(['active', 'archived']);
  });

  it('成长事件绑定校验：跨角色阶段 400，归档弧光阶段 400，可改绑与解绑', async () => {
    const characterId = await createCharacter('林远');
    const otherCharacterId = await createCharacter('顾昭');
    const arc = await createArc(characterId);
    const otherArc = await createArc(otherCharacterId, '顾昭弧光');

    await expect(
      growth.create(fixture.authorId, fixture.workId, characterId, {
        title: '错绑',
        arc_stage_id: otherArc.stages[0]!.id
      })
    ).rejects.toBeInstanceOf(BadRequestException);

    const created = await growth.create(fixture.authorId, fixture.workId, characterId, {
      title: '绑定',
      arc_stage_id: arc.stages[0]!.id
    });
    expect(created.event.arc_stage_id).toBe(arc.stages[0]!.id);

    const rebound = await growth.update(fixture.authorId, fixture.workId, created.event.id, {
      arc_stage_id: arc.stages[1]!.id
    });
    expect(rebound.arc_stage_id).toBe(arc.stages[1]!.id);
    const cleared = await growth.update(fixture.authorId, fixture.workId, created.event.id, {
      arc_stage_id: null
    });
    expect(cleared.arc_stage_id).toBeNull();

    await service.update(fixture.authorId, fixture.workId, arc.id, { status: 'archived' });
    await expect(
      growth.update(fixture.authorId, fixture.workId, created.event.id, {
        arc_stage_id: arc.stages[0]!.id
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('体检 A-01/A-04：阶段无事件与终局未完成；按角色过滤', async () => {
    const characterId = await createCharacter('林远');
    const otherCharacterId = await createCharacter('顾昭');
    const arc = await createArc(characterId);
    await createArc(otherCharacterId, '顾昭弧光');
    await growth.create(fixture.authorId, fixture.workId, characterId, {
      title: '起点事件',
      chapter_id: chapters[0]!.id,
      arc_stage_id: arc.stages[0]!.id
    });

    const result = await service.checkup(fixture.authorId, fixture.workId, characterId);
    expect(result.issues.filter((issue) => issue.code === 'A-01').map((issue) => issue.stage_id)).toEqual([
      arc.stages[1]!.id,
      arc.stages[2]!.id,
      arc.stages[3]!.id
    ]);
    expect(result.issues.find((issue) => issue.code === 'A-04')?.stage_id).toBe(arc.stages[4]!.id);
    expect(result.issues.every((issue) => issue.character_id === characterId)).toBe(true);
    expect(result.summary.total).toBe(result.issues.length);
  });

  it('体检 A-02：第 2 章绑阶段 4、第 4 章绑阶段 2 → 倒置错误', async () => {
    const characterId = await createCharacter('林远');
    const arc = await createArc(characterId);
    await growth.create(fixture.authorId, fixture.workId, characterId, {
      title: '觉醒',
      chapter_id: chapters[1]!.id,
      arc_stage_id: arc.stages[3]!.id
    });
    const back = await growth.create(fixture.authorId, fixture.workId, characterId, {
      title: '回退',
      chapter_id: chapters[3]!.id,
      arc_stage_id: arc.stages[1]!.id
    });

    const result = await service.checkup(fixture.authorId, fixture.workId);
    const a02 = result.issues.filter((issue) => issue.code === 'A-02');
    expect(a02).toHaveLength(1);
    expect(a02[0]!.event_id).toBe(back.event.id);
    expect(a02[0]!.stage_id).toBe(arc.stages[1]!.id);
    expect(result.summary.errors).toBe(1);
  });

  it('体检 A-03/A-05：阶段跳跃警告，缺剧情节点只报未落点', async () => {
    const characterId = await createCharacter('林远');
    const arc = await createArc(characterId);
    await growth.create(fixture.authorId, fixture.workId, characterId, {
      title: '起点',
      chapter_id: chapters[0]!.id,
      arc_stage_id: arc.stages[0]!.id
    });
    const jump = await growth.create(fixture.authorId, fixture.workId, characterId, {
      title: '跳跃',
      chapter_id: chapters[2]!.id,
      arc_stage_id: arc.stages[3]!.id
    });

    const result = await service.checkup(fixture.authorId, fixture.workId);
    const a03 = result.issues.filter((issue) => issue.code === 'A-03');
    expect(a03).toHaveLength(1);
    expect(a03[0]!.stage_id).toBe(arc.stages[3]!.id);
    expect(a03[0]!.event_id).toBe(jump.event.id);
    // 两条事件都缺 plot_node_id → 各报一条 A-05，且不参与 A-02
    expect(result.issues.filter((issue) => issue.code === 'A-05')).toHaveLength(2);
    expect(result.issues.some((issue) => issue.code === 'A-02')).toBe(false);
  });

  it('作品 / 角色 / 弧光归属校验：跨作者或不存在 404', async () => {
    const characterId = await createCharacter('林远');
    const arc = await createArc(characterId);

    await expect(service.list(fixture.otherAuthorId, fixture.workId, characterId)).rejects.toBeInstanceOf(
      NotFoundException
    );
    await expect(
      service.list(fixture.authorId, fixture.workId, randomUUID())
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.detail(fixture.authorId, fixture.workId, randomUUID())
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.checkup(fixture.authorId, fixture.workId, randomUUID())
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(arc.id).toBeTruthy();
  });

  it('改名与改说明不影响 active 状态并写审计', async () => {
    const characterId = await createCharacter('林远');
    const arc = await createArc(characterId);
    const patched = await service.update(fixture.authorId, fixture.workId, arc.id, {
      name: '新名字',
      description: '新说明'
    });
    expect(patched.name).toBe('新名字');
    expect(patched.description).toBe('新说明');
    expect(patched.status).toBe('active');
    expect(auditMock.record).toHaveBeenCalledWith(
      fixture.authorId,
      'character_arc_update',
      'character_arc',
      arc.id,
      expect.objectContaining({ character_id: characterId, archived: false }),
      fixture.workId,
      expect.anything()
    );
  });
});
