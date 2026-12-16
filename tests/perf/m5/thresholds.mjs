// M5 发布加固 · 性能门槛唯一来源。
// 口径：docs/04-功能交付档案/M5-发布加固/01-范围与验收.md §三（M5-03–M5-07）。
// 任何采样脚本只从这里取阈值，报告中的 pass/fail 由此计算，避免脚本各写一份数字。

export const THRESHOLDS = {
  /** PF-01 非流式接口（50 并发混合读/写，不含模型网络） */
  api: { p95Ms: 200, p99Ms: 500, concurrency: 50, errorRateMax: 0.001 },
  /** PF-02 SSE 首包（首个事件到达；不含模型排队） */
  sse: { p95Ms: 500, p99Ms: 1000, samples: 30 },
  /** PF-04 长任务队列 */
  queue: { maxConcurrent: 8 },
  /** PF-05 核心读路径数据库查询 */
  db: { p95Ms: 50 },
  /** 编辑器输入 wall time（真实键盘事件 → 视图更新） */
  editor: {
    '2000': { p95Ms: 30, p99Ms: 60, paragraphs: 60 },
    '10000': { p95Ms: 80, p99Ms: 150, paragraphs: 300 },
    '20000': { p95Ms: 150, p99Ms: 300, paragraphs: 600 }
  },
  /** 千级章节导航（1,000 章） */
  chapterNav: { chapters: 1000, firstRenderP95Ms: 100, expandP95Ms: 50, switchP95Ms: 150 }
};

/** 判定单个指标是否达标；samples 为毫秒数组 */
export function evaluate(samples, { p95Ms, p99Ms }) {
  const summary = percentileSummary(samples);
  return {
    ...summary,
    p95LimitMs: p95Ms,
    p99LimitMs: p99Ms,
    pass: summary.count > 0 && summary.p95 <= p95Ms && summary.p99 <= p99Ms
  };
}

/** 采样汇总：p50/p95/p99/max（线性插值，与报告口径一致） */
export function percentileSummary(samples) {
  const sorted = [...samples].filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return { count: 0, p50: 0, p95: 0, p99: 0, max: 0, mean: 0 };
  return {
    count: sorted.length,
    p50: round(percentile(sorted, 50)),
    p95: round(percentile(sorted, 95)),
    p99: round(percentile(sorted, 99)),
    max: round(sorted[sorted.length - 1]),
    mean: round(sorted.reduce((sum, value) => sum + value, 0) / sorted.length)
  };
}

export function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const rank = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (rank - lower);
}

function round(value) {
  return Number(value.toFixed(2));
}
