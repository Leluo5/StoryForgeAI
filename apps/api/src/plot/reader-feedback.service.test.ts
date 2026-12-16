import { randomUUID } from 'node:crypto';
import { createEmptyDocument } from '@storyforge/editor-schema';
import type { ProseMirrorNode } from '@storyforge/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { ChapterEntity } from '../database/chapter.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { ReaderFeedbackLinkEntity } from '../database/reader-feedback-link.entity';
import { ReaderFeedbackService } from './reader-feedback.service';

// M3c-6 T22 读者反馈服务单测（真实 PostgreSQL；读者反馈闭环设计 §6.1–§6.4 / 评审 F-01–F-07）
// 覆盖：区间展开与汇总口径（最新覆盖、情绪加权）、取值/区间校验、重复 409、500 条上限、
//       201 章上限、删条目级联、删结束章失效标记与重新确认、R-01–R-03 洞察、列表过滤。
// 本沙箱无 PostgreSQL（127.0.0.1:5433 ECONNREFUSED）时不执行，待 CI 复跑。

let fixture: WritingFixture;
let service: ReaderFeedbackService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  service = new ReaderFeedbackService(fixture.dataSource, { record: vi.fn() } as never);
});

afterEach(async () => {
  await destroyWritingFixture(fixture);
});

async function createEntry(overrides: { entry_type?: string; work_id?: string | null } = {}): Promise<string> {
  const repository = fixture.dataSource.getRepository(KnowledgeEntryEntity);
  const id = randomUUID();
  await repository.save(
    repository.create({
      id,
      owner_id: fixture.authorId,
      library_scope: overrides.work_id ? 'work' : 'global',
      work_id: overrides.work_id ?? null,
      entry_type: overrides.entry_type ?? 'reader_feedback',
      title: '读者反馈',
      title_key: `reader-feedback-${id}`,
      original_text: '反馈原文',
      content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0'),
      search_text: '',
      structured: null,
      structure_status: 'ready',
      origin: 'manual',
      version: 1
    })
  );
  return id;
}

async function addChapter(position: number, text = ''): Promise<string> {
  const repository = fixture.dataSource.getRepository(ChapterEntity);
  const document = text
    ? ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } as ProseMirrorNode)
    : createEmptyDocument();
  const chapter = await repository.save(
    repository.create({
      id: randomUUID(),
      work_id: fixture.workId,
      volume_id: fixture.volumeId,
      title: `第${position + 1}章`,
      position,
      document,
      version: 0,
      content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0')
    })
  );
  return chapter.id;
}

async function createLink(overrides: Record<string, unknown> = {}) {
  const { link } = await service.create(fixture.authorId, fixture.workId, {
    entry_id: overrides.entry_id as string,
    start_chapter_id: (overrides.start_chapter_id as string) ?? fixture.chapterId,
    end_chapter_id: (overrides.end_chapter_id as string | null) ?? null,
    signal_kind: (overrides.signal_kind as 'drop_rate') ?? 'drop_rate',
    metric_value: (overrides.metric_value as number) ?? 10,
    ...overrides
  } as never);
  return link;
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  try {
    await promise;
  } catch (error) {
    const response = (error as { getResponse?: () => unknown }).getResponse?.();
    expect((response as { code?: string } | undefined)?.code).toBe(code);
    return;
  }
  throw new Error(`未抛出异常：期望 ${code}`);
}

describe('ReaderFeedbackService', () => {
  it('区间展开与汇总口径：最新覆盖 + 情绪样本量加权（RF-01/RF-05/RF-06/RF-15）', async () => {
    const entryId = await createEntry();
    // 同条目同区间同信号只允许一条（RF-11），第二条情绪样本挂另一个反馈条目
    const secondEntryId = await createEntry();
    const chapter2 = await addChapter(1, '正文');
    const chapter3 = await addChapter(2, '正文');

    const older = await createLink({
      entry_id: entryId,
      start_chapter_id: fixture.chapterId,
      end_chapter_id: chapter3,
      metric_value: 12
    });
    // 固定旧关联的 updated_at，避免同毫秒创建时 (updated_at, id) 排序不确定
    await fixture.dataSource
      .getRepository(ReaderFeedbackLinkEntity)
      .update({ id: older.id }, { updated_at: new Date(Date.now() - 60_000) });
    await createLink({ entry_id: entryId, start_chapter_id: fixture.chapterId, metric_value: 18 });
    await createLink({
      entry_id: entryId,
      start_chapter_id: fixture.chapterId,
      end_chapter_id: chapter3,
      signal_kind: 'sentiment',
      metric_value: -20,
      sample_size: 90
    });
    await createLink({
      entry_id: secondEntryId,
      start_chapter_id: fixture.chapterId,
      end_chapter_id: chapter3,
      signal_kind: 'sentiment',
      metric_value: -80,
      sample_size: 10
    });

    const summary = await service.summary(fixture.authorId, fixture.workId, {});
    expect(summary.chapters).toHaveLength(3);
    const [first, second, third] = summary.chapters;
    // 第一章有更新的单章关联，按 (updated_at, id) 覆盖为 18
    expect(first!.drop_rate).toBe(18);
    expect(second!.drop_rate).toBe(12);
    expect(third!.drop_rate).toBe(12);
    // 情绪加权平均 (-20*90 + -80*10) / 100 = -26
    expect(first!.sentiment).toBe(-26);
    expect(second!.sentiment).toBe(-26);
    expect(first!.feedback_count).toBe(4);
    expect(second!.feedback_count).toBe(3);
    expect([...second!.entry_ids].sort()).toEqual([entryId, secondEntryId].sort());
  });

  it('取值与区间校验：非反馈条目 422、起始晚于结束 400、下滑 120 越界 400（RF-02/RF-03/RF-04）', async () => {
    const otherEntry = await createEntry({ entry_type: 'technique' });
    await expectCode(createLink({ entry_id: otherEntry }), 'READER_FEEDBACK_ENTRY_TYPE');

    const entryId = await createEntry();
    const chapter2 = await addChapter(1, '正文');
    await expectCode(
      createLink({ entry_id: entryId, start_chapter_id: chapter2, end_chapter_id: fixture.chapterId }),
      'READER_FEEDBACK_RANGE_INVALID'
    );
    await expectCode(createLink({ entry_id: entryId, metric_value: 120 }), 'READER_FEEDBACK_VALUE_RANGE');
  });

  it('同一区间与信号重复返回 409（RF-11）', async () => {
    const entryId = await createEntry();
    await createLink({ entry_id: entryId });
    await expectCode(createLink({ entry_id: entryId }), 'READER_FEEDBACK_LINK_DUPLICATE');
  });

  it('单作品第 501 条关联返回 409（RF-12）', async () => {
    const entries = Array.from({ length: 500 }, () => ({
      id: randomUUID(),
      owner_id: fixture.authorId,
      library_scope: 'global',
      work_id: null,
      entry_type: 'reader_feedback',
      title: '读者反馈',
      title_key: randomUUID(),
      original_text: '反馈原文',
      content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0')
    }));
    await fixture.dataSource.getRepository(KnowledgeEntryEntity).insert(entries);
    await fixture.dataSource.getRepository(ReaderFeedbackLinkEntity).insert(
      entries.map((entry) => ({
        id: randomUUID(),
        work_id: fixture.workId,
        entry_id: entry.id,
        start_chapter_id: fixture.chapterId,
        signal_kind: 'drop_rate',
        metric_value: '10',
        created_by: fixture.authorId
      }))
    );
    const extraEntry = await createEntry();
    await expectCode(createLink({ entry_id: extraEntry }), 'READER_FEEDBACK_LINK_LIMIT');
  });

  it('区间覆盖 201 章返回 400（RF-07）', async () => {
    const entryId = await createEntry();
    const chapters = Array.from({ length: 200 }, (_, index) => ({
      id: randomUUID(),
      work_id: fixture.workId,
      volume_id: fixture.volumeId,
      title: `第${index + 2}章`,
      position: index + 1,
      document: createEmptyDocument(),
      version: 0,
      content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0')
    }));
    await fixture.dataSource.getRepository(ChapterEntity).insert(chapters as never);
    await expectCode(
      createLink({ entry_id: entryId, end_chapter_id: chapters[chapters.length - 1]!.id }),
      'READER_FEEDBACK_RANGE_TOO_LARGE'
    );
  });

  it('删除知识库条目级联删除关联（RF-08）', async () => {
    const entryId = await createEntry();
    await createLink({ entry_id: entryId });
    await fixture.dataSource.getRepository(KnowledgeEntryEntity).delete({ id: entryId });
    expect(await fixture.dataSource.getRepository(ReaderFeedbackLinkEntity).count()).toBe(0);
  });

  it('删除区间结束章置 truncated 并跳过汇总，PATCH 重新确认后恢复（RF-09/RF-13）', async () => {
    const entryId = await createEntry();
    const endChapter = await addChapter(1, '正文');
    const created = await createLink({ entry_id: entryId, end_chapter_id: endChapter });

    await fixture.dataSource.getRepository(ChapterEntity).delete({ id: endChapter });
    const truncated = await fixture.dataSource
      .getRepository(ReaderFeedbackLinkEntity)
      .findOneByOrFail({ id: created.id });
    expect(truncated.truncated).toBe(true);
    expect(truncated.end_chapter_id).toBeNull();
    const skipped = await service.summary(fixture.authorId, fixture.workId, {});
    expect(skipped.chapters[0]!.drop_rate).toBeNull();

    const confirmed = await service.update(fixture.authorId, fixture.workId, created.id, {
      start_chapter_id: created.start_chapter_id,
      truncated: false
    });
    expect(confirmed.link.truncated).toBe(false);
    const restored = await service.summary(fixture.authorId, fixture.workId, {});
    expect(restored.chapters[0]!.drop_rate).toBe(10);
  });

  it('洞察 R-01/R-02/R-03：下滑最大、连续负向、无数据章节（RF-10/RF-14）', async () => {
    const entryId = await createEntry();
    const chapter2 = await addChapter(1, '正文');
    const chapter3 = await addChapter(2, '正文');
    const chapter4 = await addChapter(3, '正文');
    await addChapter(4, '正文');

    for (const chapterId of [chapter2, chapter3, chapter4]) {
      await createLink({ entry_id: entryId, start_chapter_id: chapterId, signal_kind: 'sentiment', metric_value: -40 });
    }
    await createLink({ entry_id: entryId, start_chapter_id: chapter2, metric_value: 30 });
    await createLink({ entry_id: entryId, start_chapter_id: chapter3, metric_value: 30 });

    const summary = await service.summary(fixture.authorId, fixture.workId, {});
    // 并列下滑最大取靠前章节
    expect(summary.insights.top_drop_chapter).toEqual({ chapter_id: chapter2, value: 30 });
    expect(summary.insights.negative_runs).toEqual([
      { start_chapter_id: chapter2, end_chapter_id: chapter4, length: 3 }
    ]);
    // 第一章无正文不报；第五章有正文且无关联
    expect(summary.insights.missing_chapters).toHaveLength(1);
    expect(summary.insights.missing_chapters[0]).not.toBe(fixture.chapterId);
  });

  it('列表按条目/信号/覆盖章节过滤（§5.2）', async () => {
    const entryId = await createEntry();
    const chapter2 = await addChapter(1, '正文');
    const drop = await createLink({ entry_id: entryId, start_chapter_id: fixture.chapterId, end_chapter_id: chapter2 });
    const retention = await createLink({
      entry_id: entryId,
      start_chapter_id: chapter2,
      signal_kind: 'retention',
      metric_value: 60
    });

    const bySignal = await service.list(fixture.authorId, fixture.workId, { signal_kind: 'retention' });
    expect(bySignal.links.map((link) => link.id)).toEqual([retention.id]);

    const byChapter = await service.list(fixture.authorId, fixture.workId, {
      from_chapter_id: chapter2,
      to_chapter_id: chapter2
    });
    expect(byChapter.links.map((link) => link.id).sort()).toEqual([drop.id, retention.id].sort());
  });
});
