import { ApiError } from '../api/client';
import type { ReaderChapterSummary, ReaderSignalKind } from '@storyforge/contracts';

// M3c-6 T23 读者反馈展示口径（读者反馈闭环设计 §6.2 / §7.1）
// 信号文案、数值格式、章节色调与错误提示集中在此，面板与编辑器侧栏共用。

export const READER_SIGNAL_LABEL: Record<ReaderSignalKind, string> = {
  drop_rate: '追读下滑',
  retention: '留存',
  abandon_rate: '弃坑',
  sentiment: '情绪',
  note: '备注'
};

/** 高下滑阈值：仅用于颜色区分「有数据 / 高下滑 / 负向」，不参与洞察判定 */
export const HIGH_DROP_THRESHOLD = 20;

export function formatSignalValue(kind: ReaderSignalKind, value: number | null): string {
  if (value === null) return '—';
  if (kind === 'note') return '';
  const suffix = kind === 'sentiment' ? '' : '%';
  return `${value}${suffix}`;
}

export type ReaderChapterTone = 'none' | 'has-data' | 'high-drop' | 'negative';

/** 章节行色调：无数据 → 普通；下滑 ≥ 20 → 高下滑；情绪 < -30 → 负向 */
export function readerChapterTone(row: ReaderChapterSummary): ReaderChapterTone {
  if (row.feedback_count === 0) return 'none';
  if (row.sentiment !== null && row.sentiment < -30) return 'negative';
  if (row.drop_rate !== null && row.drop_rate >= HIGH_DROP_THRESHOLD) return 'high-drop';
  return 'has-data';
}

const READER_ERROR_LABEL: Record<string, string> = {
  PLOT_READER_FEEDBACK_DISABLED: '读者反馈功能未开启',
  READER_FEEDBACK_LINK_DUPLICATE: '同一区间与信号已存在关联',
  READER_FEEDBACK_LINK_LIMIT: '单作品最多 500 条反馈关联',
  READER_FEEDBACK_RANGE_INVALID: '章节区间不合法，请重新选择起止章',
  READER_FEEDBACK_RANGE_TOO_LARGE: '单条关联最多覆盖 200 章',
  READER_FEEDBACK_ENTRY_TYPE: '所选条目不是读者反馈',
  READER_FEEDBACK_VALUE_INVALID: '纯备注不能带数值',
  READER_FEEDBACK_VALUE_REQUIRED: '该信号必须填写数值',
  READER_FEEDBACK_VALUE_RANGE: '数值超出允许范围',
  READER_FEEDBACK_VALUE_SCALE: '数值最多两位小数'
};

/** 业务错误码在 details.code（外层 code 由 HTTP 状态映射），两处都取 */
export function readerErrorCode(cause: unknown): string | undefined {
  if (!(cause instanceof ApiError)) return undefined;
  const detail = cause.details as { code?: unknown } | undefined;
  if (detail && typeof detail.code === 'string') return detail.code;
  return cause.code;
}

export function readerFeedbackErrorMessage(cause: unknown, fallback = '读者反馈操作失败'): string {
  const code = readerErrorCode(cause);
  if (code && READER_ERROR_LABEL[code]) return READER_ERROR_LABEL[code];
  if (cause instanceof Error && cause.message) return cause.message;
  return fallback;
}

/** 该章是否被关联区间覆盖（chapterId → 章序来自汇总结果） */
export function coversChapter(
  link: { start_chapter_id: string; end_chapter_id: string | null },
  chapterId: string,
  order: Map<string, number>
): boolean {
  const start = order.get(link.start_chapter_id);
  const chapter = order.get(chapterId);
  if (start === undefined || chapter === undefined) return false;
  const end = link.end_chapter_id === null ? start : order.get(link.end_chapter_id);
  if (end === undefined) return false;
  return start <= chapter && chapter <= end;
}
