import { describe, expect, it } from 'vitest';
import {
  PlotTemplateRuleError,
  buildTemplatePreview,
  normalizeTemplateBeats
} from './plot-template-preview';

// M3c-6 T19 节拍表落树预览纯函数（节拍表落树设计 §6.1 / §10 B-01–B-05）。

const beat = (order: number, name = `节拍${order}`, description = '说明', purpose?: string) => ({
  name,
  order,
  description,
  ...(purpose !== undefined ? { purpose } : {})
});

const beats = [3, 1, 2, 5, 4].map((order) => beat(order));

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return error instanceof PlotTemplateRuleError ? error.code : 'UNKNOWN';
  }
  return 'NO_ERROR';
}

describe('normalizeTemplateBeats', () => {
  it('按 order 升序，默认应用全部，无跳过项', () => {
    const result = normalizeTemplateBeats(beats);
    expect(result.beats.map((item) => item.order)).toEqual([1, 2, 3, 4, 5]);
    expect(result.applied).toHaveLength(5);
    expect(result.skipped_orders).toEqual([]);
  });

  it('只应用指定 order，并算出跳过项', () => {
    const result = normalizeTemplateBeats(beats, [2, 4]);
    expect(result.applied.map((item) => item.order)).toEqual([2, 4]);
    expect(result.skipped_orders).toEqual([1, 3, 5]);
  });

  it('节拍 order 重复拒绝', () => {
    expect(codeOf(() => normalizeTemplateBeats([beat(1), beat(1)]))).toBe('PLOT_TEMPLATE_BEATS_DUPLICATE');
  });

  it('模板没有节拍拒绝', () => {
    expect(codeOf(() => normalizeTemplateBeats([]))).toBe('PLOT_TEMPLATE_BEATS_EMPTY');
  });

  it('选择不存在的 order 拒绝', () => {
    expect(codeOf(() => normalizeTemplateBeats(beats, [9]))).toBe('PLOT_TEMPLATE_BEAT_MISSING');
  });

  it('选择为空拒绝', () => {
    expect(codeOf(() => normalizeTemplateBeats(beats, []))).toBe('PLOT_TEMPLATE_BEATS_EMPTY');
  });

  it('超过 60 条拒绝（B-05）', () => {
    const many = Array.from({ length: 61 }, (_, index) => beat(index + 1));
    expect(codeOf(() => normalizeTemplateBeats(many))).toBe('PLOT_TEMPLATE_BEAT_LIMIT');
  });
});

describe('buildTemplatePreview', () => {
  it('首节拍 parent 为 null，后续指向前一节拍（链式父子）', () => {
    const { applied } = normalizeTemplateBeats(beats);
    const { preview } = buildTemplatePreview(applied);
    expect(preview).toHaveLength(5);
    expect(preview[0]?.parent_temp_id).toBeNull();
    expect(preview[1]?.parent_temp_id).toBe('beat-0');
    expect(preview[4]?.parent_temp_id).toBe('beat-3');
  });

  it('标题截断 120、摘要优先 purpose 再 description 截断 255', () => {
    const { applied } = normalizeTemplateBeats([
      { name: '名'.repeat(130), order: 1, description: '描'.repeat(300), purpose: '目的' },
      { name: '第二节拍', order: 2, description: '描'.repeat(300) }
    ]);
    const { preview } = buildTemplatePreview(applied);
    expect(preview[0]?.title).toHaveLength(120);
    expect(preview[0]?.summary).toBe('目的');
    expect(preview[1]?.summary).toHaveLength(255);
  });
});
