// W17 T09 节点起草锚点挑选性能门禁（纯函数；剧情强化设计 §5.3「接受后回写锚点」）
// 门禁：2000 段落文档的「收集 pid + 挑选锚点 + 段首摘要」P95 ≤ 5ms（单进程，不依赖 DB/网络）。
import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { blockTextByPid, collectBlockPids, draftAnchorExcerpt, pickDraftAnchorPid } from './plot-node-draft';

const BLOCK_COUNT = 2000;
const ITERATIONS = 100;
const P95_BUDGET_MS = 5;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[index]!;
}

const document = {
  type: 'doc',
  content: Array.from({ length: BLOCK_COUNT }, (_, index) => ({
    type: 'paragraph',
    attrs: { pid: randomUUID() },
    content: [{ type: 'text', text: `第 ${index} 段正文内容，用于锚点挑选性能门禁。` }]
  }))
};

describe('节点起草锚点挑选性能门禁', () => {
  it(`2000 段文档 P95 ≤ ${P95_BUDGET_MS}ms`, () => {
    const before = collectBlockPids(document);
    const samples: number[] = [];
    for (let i = 0; i < ITERATIONS; i += 1) {
      const start = performance.now();
      const after = collectBlockPids({
        ...document,
        content: [...document.content, { type: 'paragraph', attrs: { pid: randomUUID() }, content: [] }]
      });
      const pid = pickDraftAnchorPid(before, after);
      if (pid) draftAnchorExcerpt(blockTextByPid(document, pid));
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    expect(percentile(samples, 50)).toBeLessThanOrEqual(P95_BUDGET_MS);
    expect(percentile(samples, 95)).toBeLessThanOrEqual(P95_BUDGET_MS);
  });
});
