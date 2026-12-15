import { describe, expect, it } from 'vitest';
import type { ReaderChapterRef, ReaderLinkRef } from './reader-feedback-summary';
import { summarizeReaderFeedback } from './reader-feedback-summary';

// M3c-6 T22 读者反馈汇总纯函数单测（读者反馈闭环设计 §6.1–§6.3）
// 覆盖 RF-01 / RF-05 / RF-06 / RF-09 / RF-10 / RF-14 / RF-15 与 R-01–R-03 边界。

const C = {
  c1: '11111111-1111-4111-8111-111111111111',
  c2: '22222222-2222-4222-8222-222222222222',
  c3: '33333333-3333-4333-8333-333333333333',
  c4: '44444444-4444-4444-8444-444444444444',
  c5: '55555555-5555-4555-8555-555555555555',
  c6: '66666666-6666-4666-8666-666666666666'
};

function chapters(overrides: Partial<Record<keyof typeof C, boolean>> = {}): ReaderChapterRef[] {
  return (Object.keys(C) as Array<keyof typeof C>).map((key, index) => ({
    id: C[key],
    title: `第 ${index + 1} 章`,
    volume_title: '第一卷',
    has_content: overrides[key] ?? true
  }));
}

let counter = 0;
function link(overrides: Partial<ReaderLinkRef> = {}): ReaderLinkRef {
  counter += 1;
  return {
    id: `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`,
    entry_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    start_chapter_id: C.c1,
    end_chapter_id: null,
    truncated: false,
    signal_kind: 'drop_rate',
    metric_value: 10,
    sample_size: null,
    updated_at: '2026-12-02T08:00:00.000Z',
    ...overrides
  };
}

describe('summarizeReaderFeedback', () => {
  it('RF-01 区间展开：3–5 章的关联在三章都出现，条数与条目一致', () => {
    const result = summarizeReaderFeedback(chapters(), [
      link({ entry_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', start_chapter_id: C.c3, end_chapter_id: C.c5, metric_value: 12 })
    ]);
    const byId = new Map(result.chapters.map((chapter) => [chapter.chapter_id, chapter]));
    for (const id of [C.c3, C.c4, C.c5]) {
      expect(byId.get(id)).toMatchObject({ drop_rate: 12, feedback_count: 1 });
      expect(byId.get(id)!.entry_ids).toEqual(['eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee']);
    }
    expect(byId.get(C.c1)).toMatchObject({ drop_rate: null, feedback_count: 0, entry_ids: [] });
    expect(byId.get(C.c6)).toMatchObject({ drop_rate: null, feedback_count: 0 });
  });

  it('单章关联（结束章为空）只覆盖起始章', () => {
    const result = summarizeReaderFeedback(chapters(), [link({ start_chapter_id: C.c2, metric_value: 30 })]);
    expect(result.chapters.filter((chapter) => chapter.feedback_count > 0)).toHaveLength(1);
    expect(result.chapters[1]).toMatchObject({ chapter_id: C.c2, drop_rate: 30 });
  });

  it('RF-06 同章同信号按 (updated_at, id) 取最新，条数仍按关联数累计', () => {
    const old = link({ start_chapter_id: C.c2, metric_value: 10, updated_at: '2026-12-01T08:00:00.000Z' });
    const fresh = link({ start_chapter_id: C.c2, metric_value: 25, updated_at: '2026-12-03T08:00:00.000Z' });
    const result = summarizeReaderFeedback(chapters(), [old, fresh]);
    expect(result.chapters[1]).toMatchObject({ drop_rate: 25, feedback_count: 2 });
  });

  it('（updated_at 相同）按 id 字典序取最新，结果稳定', () => {
    const low = link({ id: '00000000-0000-4000-8000-000000000001', start_chapter_id: C.c2, metric_value: 10 });
    const high = link({ id: '00000000-0000-4000-8000-000000000002', start_chapter_id: C.c2, metric_value: 40 });
    expect(summarizeReaderFeedback(chapters(), [low, high]).chapters[1]!.drop_rate).toBe(40);
    expect(summarizeReaderFeedback(chapters(), [high, low]).chapters[1]!.drop_rate).toBe(40);
  });

  it('RF-05 / RF-15 情绪平均：按 sample_size 加权并保留 1 位小数', () => {
    const result = summarizeReaderFeedback(chapters(), [
      link({ signal_kind: 'sentiment', metric_value: -50, sample_size: null }),
      link({ signal_kind: 'sentiment', metric_value: -10, sample_size: 3 })
    ]);
    // (-50*1 + -10*3) / 4 = -20
    expect(result.chapters[0]!.sentiment).toBe(-20);

    const rounded = summarizeReaderFeedback(chapters(), [
      link({ signal_kind: 'sentiment', metric_value: -33.3 }),
      link({ signal_kind: 'sentiment', metric_value: -31.1 })
    ]);
    expect(rounded.chapters[0]!.sentiment).toBe(-32.2);
  });

  it('RF-09 truncated 关联不参与汇总', () => {
    const result = summarizeReaderFeedback(chapters(), [
      link({ start_chapter_id: C.c2, end_chapter_id: C.c4, truncated: true, metric_value: 60 })
    ]);
    expect(result.chapters.every((chapter) => chapter.feedback_count === 0)).toBe(true);
    expect(result.chapters.every((chapter) => chapter.drop_rate === null)).toBe(true);
  });

  it('区间筛选按章序闭区间裁剪输出，关联仍按完整章序展开', () => {
    const result = summarizeReaderFeedback(
      chapters(),
      [link({ start_chapter_id: C.c1, end_chapter_id: C.c5, metric_value: 18 })],
      { from_chapter_id: C.c3, to_chapter_id: C.c4 }
    );
    expect(result.chapters.map((chapter) => chapter.chapter_id)).toEqual([C.c3, C.c4]);
    expect(result.chapters.map((chapter) => chapter.drop_rate)).toEqual([18, 18]);
    expect(result.chapters.map((chapter) => chapter.order)).toEqual([2, 3]);
  });

  it('信号筛选只统计指定信号，条数同步收敛', () => {
    const result = summarizeReaderFeedback(
      chapters(),
      [
        link({ start_chapter_id: C.c2, signal_kind: 'drop_rate', metric_value: 15 }),
        link({ start_chapter_id: C.c2, signal_kind: 'retention', metric_value: 80 })
      ],
      { signal_kind: 'retention' }
    );
    expect(result.chapters[1]).toMatchObject({ drop_rate: null, retention: 80, feedback_count: 1 });
  });

  it('非法或越界区间被忽略：结束章早于起始章、端点不在章序内', () => {
    const result = summarizeReaderFeedback(chapters(), [
      link({ start_chapter_id: C.c4, end_chapter_id: C.c2, metric_value: 90 }),
      link({ start_chapter_id: 'unknown-chapter', metric_value: 90 })
    ]);
    expect(result.chapters.every((chapter) => chapter.feedback_count === 0)).toBe(true);
  });

  it('R-01 下滑最大章节：并存同值时取靠前章节', () => {
    const result = summarizeReaderFeedback(chapters(), [
      link({ start_chapter_id: C.c4, metric_value: 30 }),
      link({ start_chapter_id: C.c2, metric_value: 30 }),
      link({ start_chapter_id: C.c5, metric_value: 10 })
    ]);
    expect(result.insights.top_drop_chapter).toEqual({ chapter_id: C.c2, value: 30 });
  });

  it('R-01 无下滑数据时 top_drop_chapter 为 null', () => {
    const result = summarizeReaderFeedback(chapters(), [link({ signal_kind: 'note', metric_value: null })]);
    expect(result.insights.top_drop_chapter).toBeNull();
  });

  it('R-02 连续 3 章情绪低于 -30 上报区间；不足 3 章不上报', () => {
    const three = summarizeReaderFeedback(chapters(), [
      link({ signal_kind: 'sentiment', start_chapter_id: C.c2, metric_value: -40 }),
      link({ signal_kind: 'sentiment', start_chapter_id: C.c3, metric_value: -35 }),
      link({ signal_kind: 'sentiment', start_chapter_id: C.c4, metric_value: -31 })
    ]);
    expect(three.insights.negative_runs).toEqual([
      { start_chapter_id: C.c2, end_chapter_id: C.c4, length: 3 }
    ]);

    const two = summarizeReaderFeedback(chapters(), [
      link({ signal_kind: 'sentiment', start_chapter_id: C.c2, metric_value: -40 }),
      link({ signal_kind: 'sentiment', start_chapter_id: C.c3, metric_value: -35 })
    ]);
    expect(two.insights.negative_runs).toEqual([]);
  });

  it('RF-14 负向区间中间缺一章数据视为中断，不跨章合并', () => {
    const result = summarizeReaderFeedback(chapters(), [
      link({ signal_kind: 'sentiment', start_chapter_id: C.c1, metric_value: -50 }),
      link({ signal_kind: 'sentiment', start_chapter_id: C.c2, metric_value: -50 }),
      // c3 无数据 → 中断
      link({ signal_kind: 'sentiment', start_chapter_id: C.c4, metric_value: -50 }),
      link({ signal_kind: 'sentiment', start_chapter_id: C.c5, metric_value: -50 })
    ]);
    expect(result.insights.negative_runs).toEqual([]);
  });

  it('R-02 负向值边界：-30 不算负向，-30.1 算', () => {
    const result = summarizeReaderFeedback(chapters(), [
      link({ signal_kind: 'sentiment', start_chapter_id: C.c1, metric_value: -30 }),
      link({ signal_kind: 'sentiment', start_chapter_id: C.c2, metric_value: -30.1 }),
      link({ signal_kind: 'sentiment', start_chapter_id: C.c3, metric_value: -30.1 }),
      link({ signal_kind: 'sentiment', start_chapter_id: C.c4, metric_value: -30.1 })
    ]);
    expect(result.insights.negative_runs).toEqual([
      { start_chapter_id: C.c2, end_chapter_id: C.c4, length: 3 }
    ]);
  });

  it('R-03 无数据章节只统计有正文且无关联的章节', () => {
    const result = summarizeReaderFeedback(chapters({ c6: false }), [
      link({ start_chapter_id: C.c1, metric_value: 5 })
    ]);
    expect(result.insights.missing_chapters).toEqual([C.c2, C.c3, C.c4, C.c5]);
  });
});
