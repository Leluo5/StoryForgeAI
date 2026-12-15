// M5 T03 / PF-06（M5-06）：编辑器输入 wall time 三档采样（2k/10k/20k 字）。
// 方法：在 Markdown 模式灌入固定长度正文 → 切回富文本 → 真实键盘输入，
// 页面内 keydown 捕获 + MutationObserver + rAF 计时（真实键盘事件 → 视图更新完成），
// 避免 Node 侧往返噪声，也不通过 API 直写文档（避免与自动保存竞争产生版本冲突）。
// 依赖：M5 服务（API 3002 + web 5173）已启动；由 tests/perf/m5/run.mjs 编排。
import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expectSaveStatus, loginAndOpenChapter } from '../../e2e/m1-helpers';
import { THRESHOLDS, percentileSummary } from './thresholds.mjs';

interface InputState {
  samples: number[];
  pending: number | null;
  longTasks: number[];
}

declare global {
  interface Window {
    __m5Input?: InputState;
  }
}

const OUT_DIR = resolve('test-results/perf/m5');
const KEYS = 36;

async function installProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const state: InputState = { samples: [], pending: null, longTasks: [] };
    window.__m5Input = state;
    document.addEventListener(
      'keydown',
      (event) => {
        if (!event.isTrusted) return;
        state.pending = performance.now();
      },
      true
    );
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.duration > 200) state.longTasks.push(Number(entry.duration.toFixed(2)));
        }
      }).observe({ entryTypes: ['longtask'] });
    } catch {
      // 浏览器不支持 longtask 时跳过（chromium 支持）
    }
  });
}

/** 只观察编辑器 DOM：避免保存状态等无关 UI 变更把计时拖长；MutationObserver 回调即 DOM 更新完成 */
async function attachEditorObserver(page: Page): Promise<void> {
  await page.evaluate(() => {
    const state = window.__m5Input;
    if (!state) return;
    (window as unknown as { __m5EditorObserver?: MutationObserver }).__m5EditorObserver?.disconnect();
    const editor = document.querySelector('.ProseMirror');
    if (!editor) return;
    const observer = new MutationObserver(() => {
      if (state.pending == null) return;
      const started = state.pending;
      state.pending = null;
      state.samples.push(performance.now() - started);
    });
    observer.observe(editor, { subtree: true, childList: true, characterData: true });
    (window as unknown as { __m5EditorObserver?: MutationObserver }).__m5EditorObserver = observer;
  });
}

/** 生成 paragraphs 段正文（每段约 30 字，便于对齐 2k/10k/20k 三档） */
function buildMarkdown(paragraphs: number): string {
  return Array.from(
    { length: paragraphs },
    (_, index) => `第${index + 1}段正文用于M5输入性能基准，固定长度文本确保数据集可重复。`
  ).join('\n\n');
}

async function typeSamples(page: Page): Promise<{ samples: number[]; longTasks: number[] }> {
  await page.evaluate(() => {
    if (window.__m5Input) {
      window.__m5Input.samples = [];
      window.__m5Input.longTasks = [];
      window.__m5Input.pending = null;
    }
  });
  await attachEditorObserver(page);
  await page.locator('.ProseMirror').click();
  await page.keyboard.press('Control+End');
  for (let round = 0; round < 3; round += 1) {
    await page.keyboard.type('abcdefghijkl', { delay: 0 });
  }
  await page.waitForTimeout(600);
  return page.evaluate(() => ({
    samples: [...(window.__m5Input?.samples ?? [])],
    longTasks: [...(window.__m5Input?.longTasks ?? [])]
  }));
}

test.describe('编辑器输入性能（M5-06）', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(600_000);

  test('2k/10k/20k 三档输入 wall time 达到 P95/P99 门槛', async ({ page }) => {
    await installProbe(page);
    const report: Record<string, unknown> = {
      generatedAt: new Date().toISOString(),
      method: 'trusted keydown → ProseMirror DOM mutation (MutationObserver callback)',
      keysPerSample: KEYS,
      sizes: {}
    };
    const failures: string[] = [];

    for (const [label, config] of Object.entries(THRESHOLDS.editor)) {
      await loginAndOpenChapter(page, `M5 输入性能 ${label} ${Date.now()}`);
      await page.getByRole('button', { name: 'Markdown', exact: true }).click();
      await page.getByLabel('Markdown 正文').fill(buildMarkdown(config.paragraphs));
      await page.getByRole('button', { name: '富文本', exact: true }).click();
      await expect(page.locator('.ProseMirror')).toBeVisible();
      await expectSaveStatus(page, '已同步');
      await page.waitForTimeout(1_000);

      const chars = await page.evaluate(() => document.querySelector('.ProseMirror')?.textContent?.length ?? 0);
      const { samples, longTasks } = await typeSamples(page);
      const summary = percentileSummary(samples);
      const pass = summary.count >= 30 && summary.p95 <= config.p95Ms && summary.p99 <= config.p99Ms;
      const domCount = await page.evaluate(() => ({
        paragraphs: document.querySelectorAll('.ProseMirror p').length,
        widgets: document.querySelectorAll('[data-role-mark]').length
      }));
      (report.sizes as Record<string, unknown>)[label] = {
        paragraphs: config.paragraphs,
        chars,
        summary,
        limits: config,
        pass,
        longTasks,
        domCount
      };
      if (!pass) failures.push(`${label} 字：P95 ${summary.p95}ms / P99 ${summary.p99}ms（采样 ${summary.count}）`);
      // 等自动保存落盘，避免影响下一档
      await expectSaveStatus(page, '已同步').catch(() => undefined);
    }

    if (!mkdirSync(OUT_DIR, { recursive: true })) {
      // 目录已存在时 mkdir 返回 undefined，属正常
    }
    writeFileSync(resolve(OUT_DIR, 'editor-input.json'), `${JSON.stringify(report, null, 2)}\n`);
    expect(failures, `未达门槛：${failures.join('；')}`).toEqual([]);
  });
});
