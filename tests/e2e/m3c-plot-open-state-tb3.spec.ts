// 剧情开启态浏览器 E2E · TB.3 四条主路径（伏笔 / 时间线 / 一致性 / 章末钩子）。
// 与 m3c-plot-open-state.spec.ts 同一模式、独立成文件，避免单文件继续膨胀：
// - 后端能力开关由 playwright.config.ts 的 webServer.env 显式注入
//   （PLOT_FORESHADOW / PLOT_TIMELINE / PLOT_CONSISTENCY / PLOT_HOOKS）；
// - 前端同名 dual 开关在 NODE_ENV=test 下不随服务端下发（RUNTIME_FLAGS_ENABLED=false 时
//   /runtime-flags/effective 直接 404、服务端快照为空），按既有约定用 addInitScript 写 localStorage；
// - 关闭态回归仍由既有 spec 覆盖（这些 spec 不写本文件的四个本机键）。
import { expect, test, type Page } from '@playwright/test';
import { loginAndOpenChapter } from './m1-helpers';

/** TB.3 四条主路径的前端同名开关 */
const OPEN_STATE_FLAGS = ['plot.foreshadow', 'plot.timeline', 'plot.consistency', 'plot.hooks'] as const;

async function enablePlotOpenState(page: Page): Promise<void> {
  await page.addInitScript((keys: readonly string[]) => {
    for (const key of keys) window.localStorage.setItem(key, '1');
  }, OPEN_STATE_FLAGS);
}

async function openPlotTab(page: Page): Promise<void> {
  await page.getByRole('group', { name: '创作功能入口' }).getByRole('button', { name: '剧情树' }).click();
  await expect(page).toHaveURL(/tab=plot/);
}

function plotEntries(page: Page) {
  // W25a：伏笔 / 时间线 / 一致性入口留在剧情页签的检查器底部
  return page.locator('aside.plot-tab-inspector .plot-extra-entries');
}

test('开启态：伏笔台账入口可见且可标记一条伏笔', async ({ page }) => {
  await enablePlotOpenState(page);
  await loginAndOpenChapter(page, `剧情开启态伏笔 ${Date.now()}`);
  await openPlotTab(page);

  await plotEntries(page).getByRole('button', { name: '伏笔台账', exact: true }).click();
  const panel = page.getByRole('region', { name: '伏笔台账' });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('heading', { name: '伏笔台账', exact: true })).toBeVisible();

  const title = `旧宅的钥匙 ${Date.now()}`;
  await panel.getByLabel('伏笔名').fill(title);
  await panel.getByRole('button', { name: '标记伏笔', exact: true }).click();
  await expect(panel.locator('.plot-foreshadow-item').filter({ hasText: title })).toBeVisible({ timeout: 20_000 });
});

test('开启态：时间线入口可见且按章区间过滤后仍展示章条目', async ({ page }) => {
  await enablePlotOpenState(page);
  const { chapterId } = await loginAndOpenChapter(page, `剧情开启态时间线 ${Date.now()}`);
  await openPlotTab(page);

  await plotEntries(page).getByRole('button', { name: '时间线', exact: true }).click();
  const panel = page.getByRole('region', { name: '时间线' });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('heading', { name: '故事时间线', exact: true })).toBeVisible();

  const chapterItem = panel.locator('.plot-timeline-item[data-kind="chapter"]').first();
  await expect(chapterItem).toBeVisible({ timeout: 20_000 });

  // 主流程：收窄到当前章区间，列表按章序重新加载后章条目仍在
  await panel.getByLabel('起始章').selectOption(chapterId);
  await expect(chapterItem).toBeVisible({ timeout: 20_000 });
});

test('开启态：一致性检查入口可见且能跑完一次全书检查', async ({ page }) => {
  test.setTimeout(90_000);
  await enablePlotOpenState(page);
  await loginAndOpenChapter(page, `剧情开启态一致性 ${Date.now()}`);
  await openPlotTab(page);

  await plotEntries(page).getByRole('button', { name: '一致性检查', exact: true }).click();
  const panel = page.getByRole('region', { name: '一致性检查' });
  await expect(panel).toBeVisible();
  await expect(panel.locator('fieldset[aria-label="检查规则"]')).toBeVisible();

  await panel.getByRole('button', { name: '开始检查', exact: true }).click();
  await expect(panel.getByText(/检查完成：/)).toBeVisible({ timeout: 45_000 });
});

test('开启态：本章钩子入口可见且能保存一条钩子', async ({ page }) => {
  await enablePlotOpenState(page);
  await loginAndOpenChapter(page, `剧情开启态钩子 ${Date.now()}`);

  // 章末钩子的浏览器入口在编辑器「本章钩子」折叠区（默认展开），关闭态下组件返回 null
  const section = page.getByRole('region', { name: '本章钩子' });
  await expect(section).toBeVisible({ timeout: 20_000 });
  await section.getByRole('button', { name: '保存钩子', exact: true }).click();
  await expect(section.getByText('槽位 1')).toBeVisible({ timeout: 20_000 });
  await expect(section.getByRole('button', { name: /本章钩子/ })).toContainText('1/3');
});
