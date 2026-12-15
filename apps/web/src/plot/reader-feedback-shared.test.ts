import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/client';
import {
  coversChapter,
  formatSignalValue,
  readerChapterTone,
  readerErrorCode,
  readerFeedbackErrorMessage
} from './reader-feedback-shared';

// M3c-6 T23 读者反馈展示口径单测：区间覆盖、数值格式、章节色调与错误文案。

const a = '11111111-1111-4111-8111-111111111111';
const b = '22222222-2222-4222-8222-222222222222';
const c = '33333333-3333-4333-8333-333333333333';

describe('reader-feedback-shared', () => {
  it('coversChapter：单章只覆盖起始章，区间覆盖闭区间', () => {
    const order = new Map([
      [a, 0],
      [b, 1],
      [c, 2]
    ]);
    expect(coversChapter({ start_chapter_id: a, end_chapter_id: null }, a, order)).toBe(true);
    expect(coversChapter({ start_chapter_id: a, end_chapter_id: null }, b, order)).toBe(false);
    expect(coversChapter({ start_chapter_id: a, end_chapter_id: c }, b, order)).toBe(true);
    expect(coversChapter({ start_chapter_id: a, end_chapter_id: c }, c, order)).toBe(true);
    expect(coversChapter({ start_chapter_id: b, end_chapter_id: c }, a, order)).toBe(false);
  });

  it('coversChapter：端点不在章序内返回 false', () => {
    expect(coversChapter({ start_chapter_id: a, end_chapter_id: null }, 'unknown', new Map([[a, 0]]))).toBe(false);
    expect(coversChapter({ start_chapter_id: 'unknown', end_chapter_id: null }, a, new Map([[a, 0]]))).toBe(false);
  });

  it('formatSignalValue：百分比带 %，情绪不带，空值显示破折号', () => {
    expect(formatSignalValue('drop_rate', 12)).toBe('12%');
    expect(formatSignalValue('retention', 0)).toBe('0%');
    expect(formatSignalValue('sentiment', -20)).toBe('-20');
    expect(formatSignalValue('note', null)).toBe('—');
    expect(formatSignalValue('abandon_rate', null)).toBe('—');
  });

  it('readerChapterTone：无数据 / 高下滑 / 负向 / 普通有数据', () => {
    const base = {
      chapter_id: a,
      title: '第一章',
      volume_title: '第一卷',
      order: 0,
      retention: null,
      abandon_rate: null,
      feedback_count: 1,
      entry_ids: []
    };
    expect(readerChapterTone({ ...base, feedback_count: 0, drop_rate: null, sentiment: null })).toBe('none');
    expect(readerChapterTone({ ...base, drop_rate: 20, sentiment: null })).toBe('high-drop');
    expect(readerChapterTone({ ...base, drop_rate: 5, sentiment: -31 })).toBe('negative');
    expect(readerChapterTone({ ...base, drop_rate: 5, sentiment: -30 })).toBe('has-data');
    expect(readerChapterTone({ ...base, drop_rate: 19.9, sentiment: null })).toBe('has-data');
  });

  it('readerErrorCode：优先取 details.code，其次外层 code', () => {
    expect(readerErrorCode(new ApiError(409, 'CONFLICT', 'dup', { code: 'READER_FEEDBACK_LINK_DUPLICATE' }, 'r'))).toBe(
      'READER_FEEDBACK_LINK_DUPLICATE'
    );
    expect(readerErrorCode(new ApiError(400, 'BAD_REQUEST', 'bad', undefined, 'r'))).toBe('BAD_REQUEST');
    expect(readerErrorCode(new Error('x'))).toBeUndefined();
  });

  it('readerFeedbackErrorMessage：业务错误码翻译，未知回退 message', () => {
    expect(
      readerFeedbackErrorMessage(
        new ApiError(409, 'CONFLICT', 'dup', { code: 'READER_FEEDBACK_LINK_DUPLICATE' }, 'r')
      )
    ).toBe('同一区间与信号已存在关联');
    expect(
      readerFeedbackErrorMessage(
        new ApiError(400, 'BAD_REQUEST', 'bad', { code: 'READER_FEEDBACK_RANGE_TOO_LARGE' }, 'r')
      )
    ).toBe('单条关联最多覆盖 200 章');
    expect(readerFeedbackErrorMessage(new ApiError(500, 'UNKNOWN', '服务器开小差', undefined, 'r'))).toBe(
      '服务器开小差'
    );
    expect(readerFeedbackErrorMessage(null)).toBe('读者反馈操作失败');
  });
});
