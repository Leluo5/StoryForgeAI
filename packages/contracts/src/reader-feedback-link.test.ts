import { describe, expect, it } from 'vitest';
import {
  READER_FEEDBACK_MAX_LINKS,
  READER_FEEDBACK_MAX_SPAN,
  createReaderFeedbackLinkRequestSchema,
  readerChapterSummarySchema,
  readerFeedbackInsightsSchema,
  readerFeedbackLinkSchema,
  readerFeedbackListQuerySchema,
  readerFeedbackListResponseSchema,
  readerFeedbackSummaryQuerySchema,
  readerFeedbackSummarySchema,
  readerSignalKindSchema,
  updateReaderFeedbackLinkRequestSchema
} from './reader-feedback-link';

// M3c-6 T21 读者反馈契约单测（读者反馈闭环设计 §4–§5）
const uuid = () => crypto.randomUUID();

function link(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    entry_id: uuid(),
    start_chapter_id: uuid(),
    end_chapter_id: null,
    truncated: false,
    signal_kind: 'drop_rate',
    metric_value: 12.5,
    sample_size: null,
    note: '',
    created_at: '2026-12-02T08:00:00.000Z',
    updated_at: '2026-12-02T08:00:00.000Z',
    ...overrides
  };
}

function createBody(overrides: Record<string, unknown> = {}) {
  return {
    entry_id: uuid(),
    start_chapter_id: uuid(),
    signal_kind: 'drop_rate',
    metric_value: 12.5,
    ...overrides
  };
}

describe('reader-feedback-link contracts', () => {
  it('合法关联通过 strict schema；结束章可空、备注可空', () => {
    expect(readerFeedbackLinkSchema.parse(link())).toBeTruthy();
    expect(readerFeedbackLinkSchema.parse(link({ end_chapter_id: uuid(), note: '第 3 章追读下滑' }))).toBeTruthy();
  });

  it('信号枚举仅允许五种取值', () => {
    expect(readerSignalKindSchema.options).toEqual(['drop_rate', 'retention', 'abandon_rate', 'sentiment', 'note']);
    for (const invalid of ['drop', 'emotion', '', 1, null]) {
      expect(readerSignalKindSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it('metric_value 超出 -100–100 被拒绝，边界值通过', () => {
    for (const invalid of [100.01, -100.01, 120, -120]) {
      expect(readerFeedbackLinkSchema.safeParse(link({ metric_value: invalid })).success).toBe(false);
    }
    for (const valid of [100, -100, 0]) {
      expect(readerFeedbackLinkSchema.safeParse(link({ metric_value: valid })).success).toBe(true);
    }
  });

  it('sample_size 只接受正整数', () => {
    for (const invalid of [0, -1, 1.5, '3']) {
      expect(readerFeedbackLinkSchema.safeParse(link({ sample_size: invalid })).success).toBe(false);
    }
    expect(readerFeedbackLinkSchema.safeParse(link({ sample_size: 3 })).success).toBe(true);
  });

  it('备注超过 500 字被拒绝，恰好 500 字通过', () => {
    expect(readerFeedbackLinkSchema.safeParse(link({ note: 'x'.repeat(501) })).success).toBe(false);
    expect(readerFeedbackLinkSchema.safeParse(link({ note: 'x'.repeat(500) })).success).toBe(true);
  });

  it('strict：关联记录与创建请求均拒绝多余字段', () => {
    expect(readerFeedbackLinkSchema.safeParse(link({ extra: 'nope' })).success).toBe(false);
    expect(createReaderFeedbackLinkRequestSchema.safeParse(createBody({ extra: 'nope' })).success).toBe(false);
  });

  it('创建请求：note 不能带数值，非 note 必须带数值', () => {
    const noteWithValue = createReaderFeedbackLinkRequestSchema.safeParse(
      createBody({ signal_kind: 'note', metric_value: 1 })
    );
    expect(noteWithValue.success).toBe(false);

    const missingValue = createReaderFeedbackLinkRequestSchema.safeParse(
      createBody({ signal_kind: 'retention', metric_value: undefined })
    );
    expect(missingValue.success).toBe(false);

    expect(
      createReaderFeedbackLinkRequestSchema.safeParse(createBody({ signal_kind: 'note', metric_value: undefined }))
        .success
    ).toBe(true);
    expect(
      createReaderFeedbackLinkRequestSchema.safeParse(
        createBody({ signal_kind: 'sentiment', metric_value: -50, sample_size: 10 })
      ).success
    ).toBe(true);
  });

  it('更新请求：全部字段可选，空对象合法，truncated 可显式清除', () => {
    expect(updateReaderFeedbackLinkRequestSchema.safeParse({}).success).toBe(true);
    expect(updateReaderFeedbackLinkRequestSchema.safeParse({ truncated: false }).success).toBe(true);
    expect(updateReaderFeedbackLinkRequestSchema.safeParse({ end_chapter_id: null }).success).toBe(true);
    expect(updateReaderFeedbackLinkRequestSchema.safeParse({ signal_kind: 'unknown' }).success).toBe(false);
    expect(updateReaderFeedbackLinkRequestSchema.safeParse({ entry_id: uuid() }).success).toBe(false);
  });

  it('列表与汇总查询：区间与信号可选，未知字段被拒绝', () => {
    expect(readerFeedbackListQuerySchema.safeParse({}).success).toBe(true);
    expect(
      readerFeedbackListQuerySchema.safeParse({ from_chapter_id: uuid(), to_chapter_id: uuid(), signal_kind: 'note' })
        .success
    ).toBe(true);
    expect(readerFeedbackListQuerySchema.safeParse({ chapter_id: uuid() }).success).toBe(false);
    expect(readerFeedbackSummaryQuerySchema.safeParse({ from_chapter_id: 'not-uuid' }).success).toBe(false);
  });

  it('列表响应：links 数组逐项按 strict schema 校验', () => {
    expect(readerFeedbackListResponseSchema.parse({ links: [link()] }).links).toHaveLength(1);
    expect(readerFeedbackListResponseSchema.safeParse({ links: [link({ signal_kind: 'x' })] }).success).toBe(false);
  });

  it('汇总 schema：章节汇总与洞察结构可用', () => {
    const summary = {
      chapters: [
        {
          chapter_id: uuid(),
          title: '第一章',
          volume_title: '第一卷',
          order: 0,
          drop_rate: 12.5,
          retention: null,
          abandon_rate: null,
          sentiment: -20,
          feedback_count: 2,
          entry_ids: [uuid()]
        }
      ],
      insights: {
        top_drop_chapter: { chapter_id: uuid(), value: 12.5 },
        negative_runs: [{ start_chapter_id: uuid(), end_chapter_id: uuid(), length: 3 }],
        missing_chapters: [uuid()]
      }
    };
    expect(readerFeedbackSummarySchema.parse(summary)).toBeTruthy();
    expect(readerChapterSummarySchema.safeParse({ ...summary.chapters[0]!, order: -1 }).success).toBe(false);
    expect(readerFeedbackInsightsSchema.safeParse({ ...summary.insights, top_drop_chapter: null }).success).toBe(true);
    expect(readerFeedbackInsightsSchema.safeParse({ ...summary.insights, negative_runs: [{ length: 2 }] }).success).toBe(
      false
    );
  });

  it('常量与服务端口径一致：500 条 / 200 章 / 500 字', () => {
    expect(READER_FEEDBACK_MAX_LINKS).toBe(500);
    expect(READER_FEEDBACK_MAX_SPAN).toBe(200);
  });
});
