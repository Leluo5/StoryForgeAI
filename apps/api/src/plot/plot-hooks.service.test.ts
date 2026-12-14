import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { PlotHooksService } from './plot-hooks.service';
import { ChapterEntity } from '../database/chapter.entity';
import { VolumeEntity } from '../database/volume.entity';
import { ChapterHookEntity } from '../database/chapter-hook.entity';

// M3c-6 T02 钩子服务单测（真实 PostgreSQL，设计 §九 H-01–H-13 场景）
// 覆盖：槽位分配与上限、work_id 反查、状态机、跨作品回收、回收章序、体检 HK-01–06、级联。

describe('PlotHooksService', () => {
  let fixture: WritingFixture;
  let service: PlotHooksService;
  let dataSource: DataSource;

  const mockAudit = { record: vi.fn().mockResolvedValue(undefined) };

  beforeEach(async () => {
    fixture = await createWritingFixture();
    dataSource = fixture.dataSource;
    service = new PlotHooksService(dataSource, mockAudit as never);
  });

  afterEach(async () => {
    await destroyWritingFixture(fixture);
    mockAudit.record.mockClear();
  });

  /** 断言数组元素存在，收窄 undefined（项目 tsconfig 开 noUncheckedIndexedAccess） */
  function at<T>(array: T[], index: number): T {
    const item = array[index];
    if (item === undefined) throw new Error(`数组索引越界：${index}`);
    return item;
  }

  /** 添加独立测试卷与章节（隔离 fixture 默认卷，避免章序重叠） */
  async function addChapters(count: number, volumePosition = 1, volumeTitle = '测试卷') {
    const volumeRepo = dataSource.getRepository(VolumeEntity);
    const chapterRepo = dataSource.getRepository(ChapterEntity);
    const volume = await volumeRepo.save(volumeRepo.create({
      id: crypto.randomUUID(), work_id: fixture.workId, title: volumeTitle, position: volumePosition
    }));
    const chapters: ChapterEntity[] = [];
    for (let i = 0; i < count; i += 1) {
      const chapter = await chapterRepo.save(chapterRepo.create({
        id: crypto.randomUUID(),
        work_id: fixture.workId,
        volume_id: volume.id,
        title: `章${i}`,
        position: i,
        document: { type: 'doc', content: [] },
        version: 0,
        content_hash: 'x'
      }));
      chapters.push(chapter);
    }
    return chapters;
  }

  it('H-01 新建钩子：返回记录，work_id 由 chapter 反查，章节 version 不变', async () => {
    const before = await dataSource.getRepository(ChapterEntity).findOneByOrFail({ id: fixture.chapterId });
    const created = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      hook_type: 'crisis', strength: 2
    });
    expect(created.chapter_id).toBe(fixture.chapterId);
    expect(created.slot).toBe(1);
    expect(created.status).toBe('planned');
    // 不信任客户端：work_id 取章节的 work_id
    const row = await dataSource.getRepository(ChapterHookEntity).findOneByOrFail({ id: created.id });
    expect(row.work_id).toBe(fixture.workId);
    // 保存钩子不触发章节版本
    const after = await dataSource.getRepository(ChapterEntity).findOneByOrFail({ id: fixture.chapterId });
    expect(after.version).toBe(before.version);
    expect(after.content_hash).toBe(before.content_hash);
    expect(mockAudit.record).toHaveBeenCalled();
  });

  it('H-02 一章建第 4 个钩子返回 409 CHAPTER_HOOK_LIMIT', async () => {
    for (let slot = 1; slot <= 3; slot += 1) {
      await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
        hook_type: 'crisis', strength: 1
      });
    }
    await expect(
      service.create(fixture.authorId, fixture.workId, fixture.chapterId, { hook_type: 'emotion', strength: 1 })
    ).rejects.toMatchObject({ status: 409, response: { code: 'CHAPTER_HOOK_LIMIT' } });
  });

  it('H-03 回收章节属于其他作品返回 404，不写入', async () => {
    const other = await addChapters(1);
    // other 属于本作品，先用其他作者的 fixture 无法直接拿 chapter，故构造另一作品的 chapter
    const otherWorkFixture = await createWritingFixture();
    try {
      const otherChapter = await dataSource.getRepository(ChapterEntity).findOneByOrFail({ id: otherWorkFixture.chapterId });
      await expect(
        service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
          hook_type: 'twist', strength: 1, payoff_chapter_id: otherChapter.id
        })
      ).rejects.toBeInstanceOf(NotFoundException);
      const count = await dataSource.getRepository(ChapterHookEntity).countBy({ chapter_id: fixture.chapterId });
      expect(count).toBe(0);
    } finally {
      await destroyWritingFixture(otherWorkFixture);
    }
  });

  it('H-04 planted → paid 未填回收章节返回 400，状态不变', async () => {
    const created = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      hook_type: 'crisis', strength: 2
    });
    await service.patch(fixture.authorId, fixture.workId, fixture.chapterId, created.id, { status: 'planted' });
    await expect(
      service.patch(fixture.authorId, fixture.workId, fixture.chapterId, created.id, { status: 'paid' })
    ).rejects.toMatchObject({ status: 400, response: { code: 'CHAPTER_HOOK_PAYOFF_REQUIRED' } });
    const row = await dataSource.getRepository(ChapterHookEntity).findOneByOrFail({ id: created.id });
    expect(row.status).toBe('planted');
  });

  it('H-05 paid → planted 未带 confirm 返回 409，状态不变', async () => {
    const created = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      hook_type: 'crisis', strength: 2
    });
    await service.patch(fixture.authorId, fixture.workId, fixture.chapterId, created.id, { status: 'planted' });
    await service.patch(fixture.authorId, fixture.workId, fixture.chapterId, created.id, {
      status: 'paid', payoff_chapter_id: fixture.chapterId
    });
    await expect(
      service.patch(fixture.authorId, fixture.workId, fixture.chapterId, created.id, { status: 'planted' })
    ).rejects.toMatchObject({ status: 409, response: { code: 'CHAPTER_HOOK_CONFIRM_REQUIRED' } });
    const row = await dataSource.getRepository(ChapterHookEntity).findOneByOrFail({ id: created.id });
    expect(row.status).toBe('paid');
  });

  it('状态机合法迁移：planned→planted→paid，paid→planted 带 confirm', async () => {
    const created = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      hook_type: 'info_gap', strength: 3, payoff_chapter_id: fixture.chapterId
    });
    await service.patch(fixture.authorId, fixture.workId, fixture.chapterId, created.id, { status: 'planted' });
    const paid = await service.patch(fixture.authorId, fixture.workId, fixture.chapterId, created.id, {
      status: 'paid', payoff_chapter_id: fixture.chapterId
    });
    expect(paid.status).toBe('paid');
    const replanted = await service.patch(fixture.authorId, fixture.workId, fixture.chapterId, created.id, {
      status: 'planted', confirm: true
    });
    expect(replanted.status).toBe('planted');
  });

  it('非法状态迁移返回 409 CHAPTER_HOOK_INVALID_TRANSITION', async () => {
    const created = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      hook_type: 'emotion', strength: 1
    });
    // planned → paid 非法
    await expect(
      service.patch(fixture.authorId, fixture.workId, fixture.chapterId, created.id, { status: 'paid', payoff_chapter_id: fixture.chapterId })
    ).rejects.toMatchObject({ status: 409, response: { code: 'CHAPTER_HOOK_INVALID_TRANSITION' } });
  });

  it('回收章节早于埋设章节返回 400（业务规则，设计 §5.2 HK-05 对应）', async () => {
    const chapters = await addChapters(2); // 章 position 0,1
    const first = at(chapters, 0);
    const second = at(chapters, 1);
    // 埋设章在 position 1，回收章指向 position 0 → 回收早于埋设
    const created = await service.create(fixture.authorId, fixture.workId, second.id, {
      hook_type: 'crisis', strength: 2
    });
    await expect(
      service.patch(fixture.authorId, fixture.workId, second.id, created.id, {
        payoff_chapter_id: first.id
      })
    ).rejects.toMatchObject({ status: 400, response: { code: 'CHAPTER_HOOK_PAYOFF_BEFORE_PLANT' } });
  });

  it('H-06 连续 3 章强钩体检返回 HK-01', async () => {
    const chapters = await addChapters(3);
    for (const ch of chapters) {
      const hook = await service.create(fixture.authorId, fixture.workId, ch.id, { hook_type: 'crisis', strength: 3 });
      await service.patch(fixture.authorId, fixture.workId, ch.id, hook.id, { status: 'planted' });
    }
    const result = await service.checkup(fixture.authorId, fixture.workId);
    expect(result.issues.some((issue) => issue.code === 'HK-01')).toBe(true);
    expect(result.summary.warnings).toBeGreaterThanOrEqual(1);
  });

  it('H-07 连续 5 章无钩体检返回 HK-02', async () => {
    await addChapters(5);
    const result = await service.checkup(fixture.authorId, fixture.workId);
    expect(result.issues.some((issue) => issue.code === 'HK-02')).toBe(true);
  });

  it('H-08 已埋超过 10 章未回收且无计划体检返回 HK-03', async () => {
    // 12 章，第 1 章埋设 → 与末章差 11 > 10，触发 HK-03（设计 §5.2 超过 10 章）
    const chapters = await addChapters(12);
    const first = at(chapters, 0);
    const hook = await service.create(fixture.authorId, fixture.workId, first.id, {
      hook_type: 'info_gap', strength: 1
    });
    await service.patch(fixture.authorId, fixture.workId, first.id, hook.id, { status: 'planted' });
    const result = await service.checkup(fixture.authorId, fixture.workId);
    expect(result.issues.some((issue) => issue.code === 'HK-03')).toBe(true);
  });

  it('H-09 回收章节早于埋设体检返回 HK-05', async () => {
    const chapters = await addChapters(2);
    // 埋设在后（position 1），回收指向 position 0
    await service.create(fixture.authorId, fixture.workId, at(chapters, 1).id, {
      hook_type: 'twist', strength: 1, payoff_chapter_id: at(chapters, 0).id
    });
    const result = await service.checkup(fixture.authorId, fixture.workId);
    expect(result.issues.some((issue) => issue.code === 'HK-05' && issue.severity === 'error')).toBe(true);
  });

  it('H-13 缺章序的章节不参与 HK-01/HK-02/HK-03，不误报', async () => {
    // 纯函数验证：unknown 章节不入 order，不参与连续判断（设计 §5.3）
    const { buildChapterOrder } = await import('./chapter-order');
    const { runChapterHookCheckup } = await import('./plot-hooks-checkup');
    const order = buildChapterOrder(
      [{ id: 'v1', position: 1 }],
      [
        { id: 'c1', volume_id: 'v1', position: 0 },
        { id: 'c2', volume_id: 'v1', position: 1 },
        { id: 'orphan', volume_id: 'v-unknown', position: 0 } // 缺卷 → unknown
      ]
    );
    expect(order.has('orphan')).toBe(false);
    const issues = runChapterHookCheckup({
      order,
      chapters: ['c1', 'c2', 'orphan'],
      hooks: [
        { id: 'h1', chapter_id: 'c1', slot: 1, strength: 3, status: 'planted', payoff_chapter_id: null },
        { id: 'h2', chapter_id: 'orphan', slot: 1, strength: 3, status: 'planted', payoff_chapter_id: null }
      ]
    });
    // orphan 不入 order → 只有 c1 有章序，不构成连续 3 章强钩，HK-01 不触发
    expect(issues.filter((issue) => issue.code === 'HK-01' || issue.code === 'HK-02' || issue.code === 'HK-03')).toHaveLength(0);
  });

  it('H-10 删除钩子所在章节：钩子级联删除', async () => {
    const created = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      hook_type: 'emotion', strength: 1
    });
    await dataSource.getRepository(ChapterEntity).delete({ id: fixture.chapterId });
    const row = await dataSource.getRepository(ChapterHookEntity).findOneBy({ id: created.id });
    expect(row).toBeNull();
  });

  it('H-11 删除回收章节：钩子回退 planted，payoff_chapter_id 置空', async () => {
    const chapters = await addChapters(2);
    const payoff = at(chapters, 1);
    const created = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, {
      hook_type: 'crisis', strength: 2, payoff_chapter_id: payoff.id
    });
    await service.patch(fixture.authorId, fixture.workId, fixture.chapterId, created.id, { status: 'planted' });
    await dataSource.getRepository(ChapterEntity).delete({ id: payoff.id });
    const row = await dataSource.getRepository(ChapterHookEntity).findOneByOrFail({ id: created.id });
    expect(row.status).toBe('planted');
    expect(row.payoff_chapter_id).toBeNull();
  });

  it('H-12 两个请求同时建第 3 个槽位：一个成功，一个 409，不出现第 4 条', async () => {
    await service.create(fixture.authorId, fixture.workId, fixture.chapterId, { hook_type: 'crisis', strength: 1 });
    await service.create(fixture.authorId, fixture.workId, fixture.chapterId, { hook_type: 'emotion', strength: 1 });
    const results = await Promise.allSettled([
      service.create(fixture.authorId, fixture.workId, fixture.chapterId, { hook_type: 'twist', strength: 1 }),
      service.create(fixture.authorId, fixture.workId, fixture.chapterId, { hook_type: 'other', strength: 1 })
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const count = await dataSource.getRepository(ChapterHookEntity).countBy({ chapter_id: fixture.chapterId });
    expect(count).toBe(3);
  });

  it('作品级列表：支持 status / type / strength 过滤', async () => {
    const a = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, { hook_type: 'crisis', strength: 3 });
    await service.create(fixture.authorId, fixture.workId, fixture.chapterId, { hook_type: 'emotion', strength: 1 });
    const byType = await service.listByWork(fixture.authorId, fixture.workId, { type: 'crisis' });
    expect(byType.map((h) => h.id)).toContain(a.id);
    const byStrength = await service.listByWork(fixture.authorId, fixture.workId, { strength: 3 });
    expect(byStrength).toHaveLength(1);
    const byStatus = await service.listByWork(fixture.authorId, fixture.workId, { status: 'planned' });
    expect(byStatus).toHaveLength(2);
  });

  it('跨作品读取钩子返回 404', async () => {
    const created = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, { hook_type: 'crisis', strength: 1 });
    await expect(
      service.listByChapter(fixture.otherAuthorId, fixture.workId, fixture.chapterId)
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('删除钩子：硬删 + 审计，再读返回 404', async () => {
    const created = await service.create(fixture.authorId, fixture.workId, fixture.chapterId, { hook_type: 'crisis', strength: 1 });
    const result = await service.remove(fixture.authorId, fixture.workId, fixture.chapterId, created.id);
    expect(result.deleted).toBe(true);
    await expect(
      service.patch(fixture.authorId, fixture.workId, fixture.chapterId, created.id, { strength: 2 })
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
