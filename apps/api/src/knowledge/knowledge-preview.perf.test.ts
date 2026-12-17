// W18 T07 预览计算性能门禁（纯函数；知识库强化设计-P1P2 §六「预览计算慢」）
// 门禁：50 条条目 preview + flags 计算 P95 ≤ 5ms（单进程纯函数，不依赖 DB/网络）。
// 说明：接口 P95（2000 条库、50 条/页）见 bench/knowledge.bench.ts ④ 场景，门禁 P95≤300ms。
import { describe, expect, it } from 'vitest';
import { buildEntryFlags, buildEntryPreview } from './knowledge-preview';

const ENTRY_COUNT = 50;
const ITERATIONS = 200;
const P95_BUDGET_MS = 5;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[index]!;
}

const fixtures = Array.from({ length: ENTRY_COUNT }, (_, index) => ({
  entry_type: (['article', 'paper', 'novel', 'inspiration', 'setting'] as const)[index % 5]!,
  structured: {
    key_points: [`要点 ${index}-1`, `要点 ${index}-2`, `要点 ${index}-3`],
    summary: `第 ${index} 条素材摘要，用于预览行渲染与性能门禁。`.repeat(3)
  },
  original_text: `第 ${index} 条原文内容，`.repeat(80),
  has_outline: index % 2 === 0
}));

describe('预览计算性能门禁', () => {
  it(`50 条 preview + flags P95 ≤ ${P95_BUDGET_MS}ms`, () => {
    const samples: number[] = [];
    for (let i = 0; i < ITERATIONS; i += 1) {
      const start = performance.now();
      for (const fixture of fixtures) {
        buildEntryPreview(fixture as never);
        buildEntryFlags({
          tag_count: 3,
          updated_at: new Date(),
          structure_status: 'ready',
          outline_status: fixture.has_outline ? 'ready' : null,
          ref_work_count: 2
        });
      }
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    expect(percentile(samples, 50)).toBeLessThanOrEqual(P95_BUDGET_MS);
    expect(percentile(samples, 95)).toBeLessThanOrEqual(P95_BUDGET_MS);
  });
});
