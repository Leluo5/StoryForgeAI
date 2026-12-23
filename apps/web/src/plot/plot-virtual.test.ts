import { describe, expect, it } from 'vitest';
import type { PlotLink, PlotNode } from '@storyforge/contracts';
import { NODE_HEIGHT, NODE_WIDTH } from './plot-layout';
import {
  cullNodes,
  listWindow,
  nodeInBounds,
  PLOT_LIST_FALLBACK_HEIGHT,
  PLOT_LIST_OVERSCAN,
  PLOT_LIST_ROW_HEIGHT,
  PLOT_VIRTUAL_THRESHOLD,
  PLOT_VIEWPORT_BUFFER,
  PLOT_VIEWPORT_FALLBACK,
  segmentInBounds,
  shouldVirtualize,
  viewportBounds
} from './plot-virtual';

const treeId = '22222222-2222-4222-8222-222222222222';
const now = new Date().toISOString();

function node(index: number, overrides: Partial<PlotNode> = {}): PlotNode {
  return {
    id: `n-${String(index).padStart(3, '0')}`,
    tree_id: treeId,
    parent_id: null,
    sibling_order: index,
    title: `节点 ${index}`,
    summary: null,
    content: '',
    attributes: {},
    // 25 列 × N 行的网格：与 autoLayout 的 COL_GAP / ROW_GAP 同量级
    position: { x: (index % 25) * 260, y: Math.floor(index / 25) * 120 },
    group_id: null,
    origin: 'manual',
    created_at: now,
    updated_at: now,
    ...overrides
  };
}

function link(index: number): PlotLink {
  return {
    id: `link-${index}`,
    tree_id: treeId,
    source_id: `n-${String(index).padStart(3, '0')}`,
    target_id: `n-${String(index + 1).padStart(3, '0')}`,
    type: 'linear',
    label: null,
    causal_type: null,
    created_at: now
  };
}

describe('窗口化阈值与可视矩形', () => {
  it('节点数不超过阈值时保持整树渲染', () => {
    expect(shouldVirtualize(PLOT_VIRTUAL_THRESHOLD)).toBe(false);
    expect(shouldVirtualize(PLOT_VIRTUAL_THRESHOLD + 1)).toBe(true);
  });

  it('按 pan/zoom 换算逻辑坐标，并保留视口外缓冲', () => {
    const bounds = viewportBounds({ width: 1000, height: 600 }, { x: 40, y: 20 }, 2);
    expect(bounds).toEqual({
      minX: -40 / 2 - PLOT_VIEWPORT_BUFFER,
      minY: -20 / 2 - PLOT_VIEWPORT_BUFFER,
      maxX: (1000 - 40) / 2 + PLOT_VIEWPORT_BUFFER,
      maxY: (600 - 20) / 2 + PLOT_VIEWPORT_BUFFER
    });
  });

  it('容器未测量（0 尺寸）时退回兜底视口，首帧不是空白', () => {
    const bounds = viewportBounds({ width: 0, height: 0 }, { x: 0, y: 0 }, 1);
    expect(bounds.maxX - bounds.minX).toBe(PLOT_VIEWPORT_FALLBACK.width + PLOT_VIEWPORT_BUFFER * 2);
    expect(bounds.maxY - bounds.minY).toBe(PLOT_VIEWPORT_FALLBACK.height + PLOT_VIEWPORT_BUFFER * 2);
  });

  it('节点矩形按位置 + 固定尺寸判交（贴边不算可见）', () => {
    const bounds = { minX: 0, minY: 0, maxX: 500, maxY: 500 };
    expect(nodeInBounds(node(0), bounds)).toBe(true);
    expect(nodeInBounds(node(0, { position: { x: 500, y: 0 } }), bounds)).toBe(false);
    expect(nodeInBounds(node(0, { position: { x: -NODE_WIDTH, y: 0 } }), bounds)).toBe(false);
    expect(nodeInBounds(node(0, { position: { x: 0, y: 500 - NODE_HEIGHT + 1 } }), bounds)).toBe(true);
  });

  it('两端都在屏外但横穿视口的连线仍判为可见', () => {
    const bounds = { minX: 0, minY: 0, maxX: 400, maxY: 400 };
    expect(segmentInBounds({ x: -1000, y: 200 }, { x: 1000, y: 200 }, bounds)).toBe(true);
    expect(segmentInBounds({ x: -1000, y: 2000 }, { x: 1000, y: 2000 }, bounds)).toBe(false);
  });
});

describe('plot-virtual 列表窗口', () => {
  it('按滚动位置与容器高度渲染窗口 ± 缓冲', () => {
    expect(listWindow(500, 0, 480)).toEqual({ start: 0, end: Math.ceil(480 / PLOT_LIST_ROW_HEIGHT) + PLOT_LIST_OVERSCAN });
    const middle = listWindow(500, 4000, 480);
    expect(middle.start).toBe(100 - PLOT_LIST_OVERSCAN);
    expect(middle.end).toBe(112 + PLOT_LIST_OVERSCAN);
  });

  it('滚动到末尾时不超出总行数，未测量高度用兜底值', () => {
    expect(listWindow(500, 500 * PLOT_LIST_ROW_HEIGHT, 0)).toEqual({
      start: 500 - PLOT_LIST_OVERSCAN,
      end: 500
    });
    expect(listWindow(0, 0, 0)).toEqual({ start: 0, end: 0 });
    // 兜底高度参与计算，保证无布局环境也能得出非空窗口
    expect(listWindow(500, 0, 0).end).toBe(Math.ceil(PLOT_LIST_FALLBACK_HEIGHT / PLOT_LIST_ROW_HEIGHT) + PLOT_LIST_OVERSCAN);
  });
});

describe('剧情画布窗口化性能门禁（T3.3 / D-5=A）', () => {
  it('500 节点 / 499 连线的视口裁剪 P95 达标（预热 + 采样，同 02 域 annotation 门禁口径）', () => {
    const nodes = Array.from({ length: 500 }, (_, index) => node(index));
    const links = Array.from({ length: 499 }, (_, index) => link(index));
    const byId = new Map(nodes.map((item) => [item.id, item]));
    const bounds = viewportBounds({ width: 1280, height: 800 }, { x: 40, y: 40 }, 1);

    // 阈值口径：先实测再定档，本地不留余量掩盖退化；共享 runner 抢 CPU 时按 2x 放宽，
    // 仍可拦住「裁剪退化成整树 map」这类数量级回归。
    const isCi = typeof process.env.CI === 'string' && process.env.CI !== '' && process.env.CI !== 'false';
    const p95BudgetMs = isCi ? 6 : 2;

    const run = (): number => {
      const startedAt = performance.now();
      const visible = cullNodes(nodes, bounds);
      const visibleEdges = links.filter((item) => {
        const source = byId.get(item.source_id);
        const target = byId.get(item.target_id);
        if (!source || !target) return false;
        return segmentInBounds(source.position, target.position, bounds, NODE_HEIGHT);
      });
      // 1280×800 视口 + 240 缓冲下只应命中 6 列 × 9 行的一小块
      expect(visible.length).toBeLessThanOrEqual(80);
      expect(visibleEdges.length).toBeLessThanOrEqual(120);
      return performance.now() - startedAt;
    };

    for (let index = 0; index < 3; index += 1) run();
    const samples = Array.from({ length: 30 }, run).sort((a, b) => a - b);
    const p95Index = Math.max(0, Math.ceil(samples.length * 0.95) - 1);
    const p95 = samples[p95Index]!;
    // 实测值落日志，供出口回执引用；打印不改变断言口径
    console.info(
      `[plot-virtual] P95=${p95.toFixed(3)}ms budget=${p95BudgetMs}ms samples=${samples.length} ci=${isCi ? 'yes' : 'no'}`
    );
    expect(p95).toBeLessThan(p95BudgetMs);
  });
});
