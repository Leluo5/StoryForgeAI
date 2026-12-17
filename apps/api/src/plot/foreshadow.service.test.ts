import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DataSource } from 'typeorm';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { ForeshadowService } from './foreshadow.service';
import { ChapterEntity } from '../database/chapter.entity';
import { VolumeEntity } from '../database/volume.entity';
import { PlotForeshadowEntity } from '../database/plot-foreshadow.entity';
import { PlotForeshadowEventEntity } from '../database/plot-foreshadow-event.entity';

// W25a F1 §2.8 伏笔服务单测（真实 PostgreSQL）。
// 覆盖：创建带 planted 事件、逾期按全书最大章序实时计算、终态不被强化回退、
// 删除仅允许 abandoned、500 硬上限、跨作品 404、章节删除后快照保留。
describe('ForeshadowService', () => {
  let fixture: WritingFixture;
  let service: ForeshadowService;
  let dataSource: DataSource;
  let chapters: ChapterEntity[];

  beforeEach(async () => {
    fixture = await createWritingFixture();
    dataSource = fixture.dataSource;
    service = new ForeshadowService(dataSource);
    chapters = await addChapters(4);
  });

  afterEach(async () => {
    await destroyWritingFixture(fixture);
  });

  function at<T>(array: T[], index: number): T {
    const item = array[index];
    if (item === undefined) throw new Error(`数组索引越界：${index}`);
    return item;
  }

  async function addChapters(count: number): Promise<ChapterEntity[]> {
    const volumeRepo = dataSource.getRepository(VolumeEntity);
    const chapterRepo = dataSource.getRepository(ChapterEntity);
    const volume = await volumeRepo.save(
      volumeRepo.create({ id: crypto.randomUUID(), work_id: fixture.workId, title: '伏笔卷', position: 1 })
    );
    const list: ChapterEntity[] = [];
    for (let i = 0; i < count; i += 1) {
      list.push(
        await chapterRepo.save(
          chapterRepo.create({
            id: crypto.randomUUID(),
            work_id: fixture.workId,
            volume_id: volume.id,
            title: `伏笔章${i + 1}`,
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

  it('创建伏笔时写入首条 planted 事件，计划回收章为最后一章时不逾期', async () => {
    const result = await service.create(fixture.workId, fixture.authorId, {
      title: '断剑',
      summary: '开场出现缺口断剑',
      importance: 'P0',
      chapter_id: at(chapters, 0).id,
      expected_payoff_chapter_id: at(chapters, 3).id
    });
    expect(result.foreshadow.status).toBe('planted');
    expect(result.foreshadow.overdue).toBe(false);
    expect(result.event.kind).toBe('planted');
    expect(result.event.chapter_title_snapshot).toBe('伏笔章1');

    const events = await service.listEvents(fixture.workId, fixture.authorId, result.foreshadow.id);
    expect(events).toHaveLength(1);
  });

  it('逾期按全书最大章序计算，章节重排后即时变化（不缓存）', async () => {
    const created = await service.create(fixture.workId, fixture.authorId, {
      title: '旧信',
      expected_payoff_chapter_id: at(chapters, 1).id
    });
    const list = await service.list(fixture.workId, fixture.authorId, {});
    expect(list.foreshadows[0]?.overdue).toBe(true);
    expect(list.foreshadows[0]?.overdue_chapters).toBe(2);

    // 追加一章到末尾后，逾期章数随之变化（重排/新增章都按新 position 实时计算）
    const volumeId = at(chapters, 0).volume_id;
    const chapterRepo = dataSource.getRepository(ChapterEntity);
    await chapterRepo.save(
      chapterRepo.create({
        id: crypto.randomUUID(),
        work_id: fixture.workId,
        volume_id: volumeId,
        title: '伏笔章5',
        position: 4,
        document: { type: 'doc', content: [] },
        version: 0,
        content_hash: 'x'
      })
    );
    const overdueOnly = await service.list(fixture.workId, fixture.authorId, { overdue: 'true' });
    expect(overdueOnly.foreshadows.map((item) => item.id)).toContain(created.foreshadow.id);
    expect(overdueOnly.foreshadows[0]?.overdue_chapters).toBe(3);
  });

  it('回收后不再逾期；放弃必须带说明；终态不被后续强化回退', async () => {
    const created = await service.create(fixture.workId, fixture.authorId, {
      title: '密令',
      expected_payoff_chapter_id: at(chapters, 0).id
    });
    // 放弃必须带说明由契约层校验（foreshadowEventCreateRequestSchema），服务层直接落库
    const paid = await service.addEvent(fixture.workId, fixture.authorId, created.foreshadow.id, {
      kind: 'paid_off',
      chapter_id: at(chapters, 2).id,
      paragraph_pid: 'p-9'
    });
    expect(paid.foreshadow.status).toBe('paid_off');
    expect(paid.foreshadow.overdue).toBe(false);
    expect(paid.event.paragraph_pid).toBe('p-9');

    const reinforced = await service.addEvent(fixture.workId, fixture.authorId, created.foreshadow.id, {
      kind: 'reinforced'
    });
    expect(reinforced.foreshadow.status).toBe('paid_off');
  });

  it('只有 abandoned 可删除；删除后事件级联清理', async () => {
    const created = await service.create(fixture.workId, fixture.authorId, { title: '线索' });
    await expect(service.remove(fixture.workId, fixture.authorId, created.foreshadow.id)).rejects.toBeInstanceOf(
      ConflictException
    );
    await service.addEvent(fixture.workId, fixture.authorId, created.foreshadow.id, {
      kind: 'abandoned',
      note: '改线了'
    });
    await expect(service.remove(fixture.workId, fixture.authorId, created.foreshadow.id)).resolves.toEqual({
      deleted: true
    });
    expect(await dataSource.getRepository(PlotForeshadowEventEntity).count()).toBe(0);
  });

  it('单作品 500 条硬上限，超出 409', async () => {
    const repository = dataSource.getRepository(PlotForeshadowEntity);
    const rows = Array.from({ length: 500 }, (_, index) =>
      repository.create({
        id: crypto.randomUUID(),
        work_id: fixture.workId,
        node_id: null,
        title: `伏笔${index}`,
        summary: '',
        importance: 'P1',
        status: 'planted',
        expected_payoff_chapter_id: null,
        created_by: fixture.authorId,
        version: 1
      })
    );
    await repository.save(rows);
    await expect(
      service.create(fixture.workId, fixture.authorId, { title: '第 501 条' })
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('跨作品与不存在的作品一律 404', async () => {
    await expect(service.list(crypto.randomUUID(), fixture.authorId, {})).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.list(fixture.workId, fixture.otherAuthorId, {})
    ).rejects.toBeInstanceOf(NotFoundException);
    const created = await service.create(fixture.workId, fixture.authorId, { title: '线索' });
    await expect(
      service.patch(fixture.workId, fixture.otherAuthorId, created.foreshadow.id, { title: '改名' })
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('章节删除后事件保留标题快照、chapter_id 置空；计划回收章删除后不再逾期', async () => {
    const payoff = at(chapters, 0);
    const created = await service.create(fixture.workId, fixture.authorId, {
      title: '旧地图',
      chapter_id: payoff.id,
      expected_payoff_chapter_id: payoff.id
    });
    await expect(service.list(fixture.workId, fixture.authorId, {})).resolves.toBeTruthy();
    await dataSource.getRepository(ChapterEntity).delete({ id: payoff.id });
    const events = await service.listEvents(fixture.workId, fixture.authorId, created.foreshadow.id);
    expect(events[0]?.chapter_id).toBeNull();
    expect(events[0]?.chapter_title_snapshot).toBe('伏笔章1');
    const list = await service.list(fixture.workId, fixture.authorId, {});
    expect(list.foreshadows[0]?.expected_payoff_chapter_id).toBeNull();
    expect(list.foreshadows[0]?.overdue).toBe(false);
  });
});
