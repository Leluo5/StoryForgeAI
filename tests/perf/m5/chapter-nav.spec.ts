// M5 T02/T09 支撑：千章导航性能采样（M5-07）。
// 数据：tests/perf/m5/seed-thousand.mjs 预置的 1,000 章作品；服务由 run.mjs 启动。
// 指标：首次树渲染（组件 render→commit）、卷展开/折叠、章节切换（点击→URL 更新→双帧渲染）。
import { expect, test, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chapterUrl, login } from '../../e2e/m1-helpers';
import { THRESHOLDS, percentileSummary } from './thresholds.mjs';

const OUT_DIR = resolve('test-results/perf/m5');
const SEED_FILE = resolve(OUT_DIR, 'seed-thousand.json');

declare global {
  interface Window {
    __m5ChapterTreeRenderSamples?: number[];
    __m5SwitchT0?: number | null;
    __m5ToggleMs?: number | null;
  }
}

async function installProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__m5ChapterTreeRenderSamples = [];
    window.__m5SwitchT0 = null;
    window.__m5ToggleMs = null;
  });
}

async function measureToggle(page: Page, selector: string): Promise<number | null> {
  await page.evaluate((toggleSelector) => {
    window.__m5ToggleMs = null;
    const tree = document.querySelector('[role="tree"]');
    if (!tree) return;
    const button = document.querySelector(toggleSelector);
    if (!button) return;
    button.addEventListener('click', () => {
      const started = performance.now();
      const observer = new MutationObserver(() => {
        if (window.__m5ToggleMs == null) {
          window.__m5ToggleMs = performance.now() - started;
        }
        observer.disconnect();
      });
      observer.observe(tree, { subtree: true, childList: true, attributes: true });
    }, { once: true });
  }, selector);
  await page.locator(selector).first().click();
  await page.waitForTimeout(50);
  return page.evaluate(() => window.__m5ToggleMs ?? null);
}

test.describe('千级章节导航性能（M5-07）', () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(300_000);

  test('1,000 章首屏 / 展开折叠 / 章节切换达到门槛', async ({ page }) => {
    if (!existsSync(SEED_FILE)) {
      throw new Error(`缺少 ${SEED_FILE}，请先运行 node tests/perf/m5/seed-thousand.mjs`);
    }
    const seed = JSON.parse(readFileSync(SEED_FILE, 'utf8')) as {
      workId: string;
      middleChapterId: string;
      chapters: number;
    };
    await installProbe(page);
    await login(page);
    await page.goto(chapterUrl(seed.workId, seed.middleChapterId));
    await expect(page.locator('.ProseMirror')).toBeVisible();
    // 桌面与窄屏导航各有一棵 role=tree，性能采样只针对桌面可见的那棵
    const tree = page.locator('[data-chapter-tree]').first();
    await expect(tree).toBeVisible();
    await page.waitForTimeout(1_500);

    const firstRender = await page.evaluate(() => [...(window.__m5ChapterTreeRenderSamples ?? [])]);
    const firstSummary = percentileSummary(firstRender);

    // 折叠 / 展开各 10 次，采样 P95
    const toggles: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const collapsed = await measureToggle(page, '[data-volume-toggle]');
      if (collapsed != null) toggles.push(collapsed);
      const expanded = await measureToggle(page, '[data-volume-toggle]');
      if (expanded != null) toggles.push(expanded);
    }
    const toggleSummary = percentileSummary(toggles);

    // 章节切换：点击树中可见章节链接 → URL 更新 → 双帧渲染
    const switchSamples: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const links = tree.locator('[data-chapter-link]');
      const count = await links.count();
      if (count === 0) break;
      await page.evaluate(() => {
        window.__m5SwitchT0 = null;
        document.addEventListener('click', (event) => {
          const target = (event.target as HTMLElement).closest('[data-chapter-link]');
          if (target) window.__m5SwitchT0 = performance.now();
        }, { once: true, capture: true });
      });
      await links.nth(i % Math.min(count, 20)).click();
      await page.waitForURL(/\/write\/[^/]+/);
      const elapsed = await page.evaluate(
        () =>
          new Promise<number | null>((resolveFrame) => {
            if (window.__m5SwitchT0 == null) return resolveFrame(null);
            requestAnimationFrame(() =>
              requestAnimationFrame(() => resolveFrame(performance.now() - (window.__m5SwitchT0 ?? 0)))
            );
          })
      );
      if (elapsed != null) switchSamples.push(elapsed);
      await page.waitForTimeout(120);
    }
    const switchSummary = percentileSummary(switchSamples);

    const treeRows = await tree.locator('[role="treeitem"]').count();
    const report = {
      generatedAt: new Date().toISOString(),
      scenario: { chapters: seed.chapters, samples: { toggle: toggles.length, switch: switchSamples.length } },
      firstRender: { ...firstSummary, limitMs: THRESHOLDS.chapterNav.firstRenderP95Ms },
      toggle: { ...toggleSummary, limitMs: THRESHOLDS.chapterNav.expandP95Ms },
      switch: { ...switchSummary, limitMs: THRESHOLDS.chapterNav.switchP95Ms },
      renderedRows: treeRows,
      pass:
        firstSummary.count > 0 &&
        firstSummary.p95 <= THRESHOLDS.chapterNav.firstRenderP95Ms &&
        toggleSummary.p95 <= THRESHOLDS.chapterNav.expandP95Ms &&
        switchSummary.p95 <= THRESHOLDS.chapterNav.switchP95Ms,
      virtualized: treeRows < seed.chapters
    };
    if (!mkdirSync(OUT_DIR, { recursive: true })) {
      // 目录已存在
    }
    writeFileSync(resolve(OUT_DIR, 'chapter-nav.json'), `${JSON.stringify(report, null, 2)}\n`);

    expect(firstSummary.p95, `首屏 P95 ${firstSummary.p95}ms`).toBeLessThanOrEqual(
      THRESHOLDS.chapterNav.firstRenderP95Ms
    );
    expect(toggleSummary.p95, `展开/折叠 P95 ${toggleSummary.p95}ms`).toBeLessThanOrEqual(
      THRESHOLDS.chapterNav.expandP95Ms
    );
    expect(switchSummary.p95, `章节切换 P95 ${switchSummary.p95}ms`).toBeLessThanOrEqual(
      THRESHOLDS.chapterNav.switchP95Ms
    );
  });
});
