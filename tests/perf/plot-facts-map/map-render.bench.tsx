/**
 * G2 判定用「信息差地图」渲染耗时基准（M3c-6 L1 读者信息差）。
 *
 * 为什么是 jsdom 渲染基准：
 * - G2 的判定条件是「地图不卡顿」，需要可复现、可在无浏览器环境重放的度量；
 * - 地图成本 = 事实数 × 列章数（每格 1 个 td + 2–3 个 span），测量 React 提交与 DOM 建树即可定位主要成本；
 * - jsdom 无布局与绘制，读数通常**慢于**真实浏览器，因此作为保守上界使用。
 *
 * 场景（与设计 §7.5 一致）：
 * - S1 默认视图：30 章 × 50 事实（`PLOT_FACT_LIMIT` 上限）= 1500 格；
 * - S2 全量视图：200 章 × 50 事实 = 10000 格（「显示全部章节」）。
 *
 * 判定：取 7 轮中位数，S1 ≤ 400ms、S2 ≤ 1500ms（可在报告与 docs 中引用）。
 * 本机实测（2026-12-20，jsdom）：S1 ≈ 200ms、S2 ≈ 710ms，约为预算的 1/2；jsdom 无布局与绘制，
 * 真实浏览器读数通常显著更低，故预算按实测中位数的约 2 倍留出环境抖动余量。
 */
import type { PlotFact, PlotFactCheckupResponse, PlotFactOverview } from '@storyforge/contracts';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlotFactsPanel } from '../../../apps/web/src/plot/plot-facts-panel';
import type { PlotFactsClient } from '../../../apps/web/src/plot/plot-facts-client';

vi.mock('../../../apps/web/src/editor/feature-flags', async () => {
  const actual = await vi.importActual<typeof import('../../../apps/web/src/editor/feature-flags')>(
    '../../../apps/web/src/editor/feature-flags'
  );
  return { ...actual, readFeatureFlag: (key: string) => key === 'plot.infoGap' };
});

const WORK_ID = '11111111-1111-4111-8111-111111111111';
const FACT_COUNT = 50; // 与 PLOT_FACT_LIMIT 一致
const ROUNDS = 7;
const BUDGET_30 = Number(process.env.G2_MAP_BUDGET_30 ?? 400);
const BUDGET_FULL = Number(process.env.G2_MAP_BUDGET_FULL ?? 1500);

/** 线性同余伪随机，保证每次生成同一批数据（可复现） */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

function chapterId(index: number): string {
  return `22222222-2222-4222-8222-${String(index).padStart(12, '0')}`;
}

function makeChapters(count: number): { id: string; title: string; volumeTitle: string }[] {
  return Array.from({ length: count }, (_, index) => ({
    id: chapterId(index),
    title: `第${index + 1}章 ${index % 7 === 0 ? '转折' : '推进'}`,
    volumeTitle: `第${Math.floor(index / 50) + 1}卷`
  }));
}

function makeFacts(count: number, chapters: number): PlotFact[] {
  const random = seeded(20261220);
  const now = new Date('2026-12-20T00:00:00.000Z').toISOString();
  return Array.from({ length: count }, (_, index) => ({
    id: `33333333-3333-4333-8333-${String(index).padStart(12, '0')}`,
    title: `事实 ${index + 1}：${index % 3 === 0 ? '身世' : index % 3 === 1 ? '动机' : '伏笔'}`,
    summary: `第 ${Math.floor(random() * chapters) + 1} 章附近揭示`,
    planned_reveal_chapter_id: chapterId(Math.floor(random() * chapters)),
    status: 'active' as const,
    created_at: now,
    updated_at: now
  }));
}

function makeOverview(facts: PlotFact[]): PlotFactOverview[] {
  const random = seeded(987654321);
  return facts.map((fact) => ({
    fact_id: fact.id,
    reader_learn_chapter_id: fact.planned_reveal_chapter_id,
    known_character_ids: Array.from({ length: 3 + Math.floor(random() * 6) }, (_, index) => `char-${fact.id.slice(-4)}-${index}`),
    issue_codes: random() > 0.85 ? ['F-03'] : []
  }));
}

function makeClient(facts: PlotFact[], overview: PlotFactOverview[]): PlotFactsClient {
  const checkup: PlotFactCheckupResponse = {
    issues: [],
    summary: { total: 0, errors: 0, warnings: 0, infos: 0 }
  };
  const noop = async (): Promise<never> => {
    throw new Error('基准不应触达该接口');
  };
  return {
    listFacts: async () => ({ facts }),
    overview: async () => ({ overview }),
    checkup: async () => checkup,
    getFact: noop,
    createFact: noop,
    patchFact: noop,
    archiveFact: noop,
    listEvents: noop,
    listChapterEvents: noop,
    addEvent: noop,
    removeEvent: noop,
    getMatrix: noop
  } as PlotFactsClient;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

/** 挂载面板并等待事实册渲染完成 */
async function mountPanel(chapters: ReturnType<typeof makeChapters>, facts: PlotFact[]) {
  render(
    <PlotFactsPanel
      workId={WORK_ID}
      client={makeClient(facts, makeOverview(facts))}
      chapters={chapters}
      currentChapterId={chapters[chapters.length - 1]?.id}
      onOpenChapter={() => undefined}
    />
  );
  await screen.findByLabelText('事实列表');
}

/** 点击「地图」并返回「点击 → 表格提交完成」的耗时 */
function openMap(): { ms: number; cells: number } {
  const started = performance.now();
  fireEvent.click(screen.getByRole('button', { name: '地图' }));
  const ms = performance.now() - started;
  const map = screen.getByLabelText('信息差地图');
  return { ms, cells: map.querySelectorAll('td').length };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('G2 信息差地图渲染基准', () => {
  it('S1 默认视图：30 章 × 50 事实', async () => {
    const chapters = makeChapters(30);
    const facts = makeFacts(FACT_COUNT, 30);

    // 预热一轮，避免首次模块解析/样式计算污染读数
    await mountPanel(chapters, facts);
    openMap();
    cleanup();

    const samples: number[] = [];
    let cells = 0;
    for (let roundIndex = 0; roundIndex < ROUNDS; roundIndex += 1) {
      await mountPanel(chapters, facts);
      const result = openMap();
      samples.push(result.ms);
      cells = result.cells;
      // 卸载，避免多轮 DOM 累积影响后续读数
      cleanup();
    }

    const medianMs = median(samples);
    // eslint-disable-next-line no-console
    console.log(
      `[G2-S1] 30 章 × ${FACT_COUNT} 事实：中位 ${round(medianMs)}ms（样本 ${samples.map(round).join('/')}），单元格 ${cells}，预算 ${BUDGET_30}ms`
    );
    expect(cells).toBe(30 * FACT_COUNT + FACT_COUNT); // 每行额外 1 列「知情角色」
    expect(medianMs).toBeLessThanOrEqual(BUDGET_30);
  });

  it('S2 全量视图：200 章 × 50 事实（默认 30 章 → 显示全部章节）', async () => {
    const chapters = makeChapters(200);
    const facts = makeFacts(FACT_COUNT, 200);

    await mountPanel(chapters, facts);
    openMap();
    cleanup();

    const samples: number[] = [];
    let cells = 0;
    for (let roundIndex = 0; roundIndex < ROUNDS; roundIndex += 1) {
      await mountPanel(chapters, facts);
      openMap();
      const started = performance.now();
      fireEvent.click(screen.getByRole('button', { name: '显示全部章节' }));
      const elapsed = performance.now() - started;
      const map = screen.getByLabelText('信息差地图');
      cells = map.querySelectorAll('td').length;
      samples.push(elapsed);
      cleanup();
    }

    const medianMs = median(samples);
    // eslint-disable-next-line no-console
    console.log(
      `[G2-S2] 200 章 × ${FACT_COUNT} 事实：全量切换中位 ${round(medianMs)}ms（样本 ${samples.map(round).join('/')}），单元格 ${cells}，预算 ${BUDGET_FULL}ms`
    );
    expect(cells).toBe(200 * FACT_COUNT + FACT_COUNT);
    expect(medianMs).toBeLessThanOrEqual(BUDGET_FULL);
  });
});
