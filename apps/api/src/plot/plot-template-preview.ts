// M3c-6 T19 节拍表落树 —— 预览规则纯函数（节拍表落树设计 §6.1 / §6.3）
// 职责：节拍排序与去重、应用范围过滤、跳过项计算、预览链生成与截断。
// 不触库：条目读取、落点校验与草稿写入由 PlotTemplateService 负责。

import { PLOT_TEMPLATE_MAX_BEATS, type PlotTemplateBeatSnapshot, type PlotTemplatePreviewNode } from '@storyforge/contracts';

export class PlotTemplateRuleError extends Error {
  constructor(
    readonly code:
      | 'PLOT_TEMPLATE_BEATS_EMPTY'
      | 'PLOT_TEMPLATE_BEATS_DUPLICATE'
      | 'PLOT_TEMPLATE_BEATS_EXCEEDED'
      | 'PLOT_TEMPLATE_BEAT_MISSING'
      | 'PLOT_TEMPLATE_BEAT_LIMIT',
    message: string
  ) {
    super(message);
    this.name = 'PlotTemplateRuleError';
  }
}

export interface NormalizedTemplateBeats {
  /** 模板全部节拍，按 order 升序 */
  beats: PlotTemplateBeatSnapshot[];
  /** 本次应用的节拍（beat_orders 为空即全部） */
  applied: PlotTemplateBeatSnapshot[];
  /** 未应用节拍的 order，升序 */
  skipped_orders: number[];
}

export interface TemplatePreviewChain {
  preview: PlotTemplatePreviewNode[];
}

function truncate(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

/** 节拍排序、order 去重与应用范围校验（B-05 / §6.1 第 2–3 条） */
export function normalizeTemplateBeats(
  rawBeats: PlotTemplateBeatSnapshot[],
  selectedOrders?: number[]
): NormalizedTemplateBeats {
  if (rawBeats.length === 0) {
    throw new PlotTemplateRuleError('PLOT_TEMPLATE_BEATS_EMPTY', '模板没有节拍');
  }
  const beats = [...rawBeats].sort((a, b) => a.order - b.order);
  const seen = new Set<number>();
  for (const beat of beats) {
    if (seen.has(beat.order)) {
      throw new PlotTemplateRuleError('PLOT_TEMPLATE_BEATS_DUPLICATE', `节拍 order 重复：${beat.order}`);
    }
    seen.add(beat.order);
  }

  let applied = beats;
  if (selectedOrders !== undefined) {
    const selected = new Set(selectedOrders);
    for (const order of selected) {
      if (!seen.has(order)) {
        throw new PlotTemplateRuleError('PLOT_TEMPLATE_BEAT_MISSING', `模板不存在节拍 order ${order}`);
      }
    }
    applied = beats.filter((beat) => selected.has(beat.order));
  }
  if (applied.length === 0) {
    throw new PlotTemplateRuleError('PLOT_TEMPLATE_BEATS_EMPTY', '至少选择一个节拍');
  }
  if (applied.length > PLOT_TEMPLATE_MAX_BEATS) {
    throw new PlotTemplateRuleError(
      'PLOT_TEMPLATE_BEAT_LIMIT',
      `单次最多应用 ${PLOT_TEMPLATE_MAX_BEATS} 个节拍，请缩减范围`
    );
  }

  const appliedOrders = new Set(applied.map((beat) => beat.order));
  return {
    beats,
    applied,
    skipped_orders: beats.map((beat) => beat.order).filter((order) => !appliedOrders.has(order))
  };
}

/**
 * 生成预览链：每个节拍一个节点，parent_temp_id 指向前一个节拍（首节拍为 null）。
 * 标题截断 120、摘要取 purpose 或 description 截断 255（§6.1 第 5 条）。
 */
export function buildTemplatePreview(applied: PlotTemplateBeatSnapshot[]): TemplatePreviewChain {
  const preview: PlotTemplatePreviewNode[] = applied.map((beat, index) => ({
    temp_id: `beat-${index}`,
    title: truncate(beat.name, 120),
    parent_temp_id: index === 0 ? null : `beat-${index - 1}`,
    summary: truncate(beat.purpose ?? beat.description, 255)
  }));
  return { preview };
}
