// 剧情开启态浏览器 E2E（剧情规格闭环 D-8=A）。
// 后端能力开关由 playwright.config.ts 的 webServer.env 显式注入
// （PLOT_NODE_DRAFT / PLOT_DERIVE_FORK / PLOT_DIFF_MERGE），避免 NODE_ENV=test 下保持关闭态。
// 前端同名 dual 开关在测试环境不会由服务端下发（RUNTIME_FLAGS_ENABLED=false 时
// /runtime-flags/effective 直接 404，服务端快照为空），因此按既有 e2e 约定用 addInitScript
// 写 localStorage 打开本机开关；关闭态回归仍由 m3c-plot / m3c-4-plot-enhance 覆盖（不写这些键）。
// 覆盖三条入口：节点右键「起草本章」可用、分叉推衍区可见、增量差异合并勾选区可见。
import { expect, test, type Page } from '@playwright/test';
import { loginAndOpenChapter } from './m1-helpers';

/** 开启态本机开关：与后端 PLOT_* 成对的三个 dual 前端键 */
const OPEN_STATE_FLAGS = ['plot.nodeDraft', 'plot.deriveFork', 'plot.diffMerge'] as const;

async function enablePlotOpenState(page: Page): Promise<void> {
  await page.addInitScript((keys: readonly string[]) => {
    for (const key of keys) window.localStorage.setItem(key, '1');
  }, OPEN_STATE_FLAGS);
}

async function openPlotTab(page: Page): Promise<void> {
  await page.getByRole('group', { name: '创作功能入口' }).getByRole('button', { name: '剧情树' }).click();
  await expect(page).toHaveURL(/tab=plot/);
}

async function buildTree(page: Page): Promise<void> {
  await openPlotTab(page);
  await page.getByRole('button', { name: '新建空树', exact: true }).click();
  await expect(page.locator('.plot-workspace').getByRole('status').filter({ hasText: '剧情树已创建' }).first()).toBeVisible();

  // W20 起节点检查器就地渲染在 aside.plot-tab-inspector
  const aside = page.locator('aside.plot-tab-inspector');
  for (const title of ['开端', '转折']) {
    await page.getByRole('button', { name: '新增节点', exact: true }).click();
    await page.getByRole('button', { name: '新节点 来源 手动' }).first().click();
    await aside.getByLabel('标题', { exact: true }).fill(title);
    await aside.getByRole('button', { name: '保存节点' }).click();
    await expect(page.getByRole('button', { name: `${title} 来源 手动` })).toBeVisible();
  }
}

test('开启态：剧情节点右键「起草本章」可用并创建起草任务', async ({ page }) => {
  await enablePlotOpenState(page);
  await loginAndOpenChapter(page, `剧情开启态起草 ${Date.now()}`);
  await buildTree(page);

  await page.getByRole('button', { name: '开端 来源 手动' }).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: '剧情节点操作' });
  await expect(menu).toBeVisible();

  const draftItem = menu.getByRole('menuitem', { name: /起草本章/ });
  // 入口可用：菜单项未禁用（未接线或开关关闭时为禁用 / 不注册）
  await expect(draftItem).toBeEnabled();
  await draftItem.click();
  await expect(
    page.locator('.plot-workspace').getByRole('status').filter({ hasText: '起草任务已创建，结果将进入修订集' }).first()
  ).toBeVisible({ timeout: 20_000 });
});

test('开启态：分叉推衍区可见', async ({ page }) => {
  await enablePlotOpenState(page);
  await loginAndOpenChapter(page, `剧情开启态分叉 ${Date.now()}`);
  await buildTree(page);

  const aside = page.locator('aside.plot-tab-inspector');
  await page.getByRole('button', { name: '开端 来源 手动' }).click();
  await aside.getByLabel('场所', { exact: true }).fill('客栈');
  await aside.getByLabel('核心背景', { exact: true }).fill('主角被追杀');
  await aside.getByLabel('角色 1 名称', { exact: true }).fill('林澈');
  await aside.getByRole('button', { name: '开始推衍', exact: true }).click();

  // 推衍会话建立后，plot.deriveFork 开启时在会话视图内挂载分叉区（关闭时整块 return null）
  const fork = aside.getByRole('region', { name: '分叉推衍' });
  await expect(fork).toBeVisible({ timeout: 40_000 });
  await expect(fork.getByRole('heading', { name: '分叉推衍', exact: true })).toBeVisible();
  await expect(fork.getByRole('button', { name: '创建分叉', exact: true })).toBeVisible();
  await expect(fork.getByText('本会话还没有分叉。')).toBeVisible();
});

test('开启态：增量差异合并勾选区可见且默认全不勾选', async ({ page }) => {
  test.setTimeout(120_000);
  await enablePlotOpenState(page);
  const { chapterId } = await loginAndOpenChapter(page, `剧情开启态差异 ${Date.now()}`);
  await buildTree(page);

  await page.getByRole('button', { name: '自动建树', exact: true }).click();
  const section = page.getByRole('region', { name: '增量重建' });
  await expect(section).toBeVisible();

  // 章节列表复用自动建树预览已加载的数据；label 包裹 select 时选项文本会污染可访问名，
  // 按表单内顺序定位（与 m3c-4 锚点用例同口径）。区间选同一章（1 章，满足服务端跨度校验）。
  const rangeForm = section.locator('.plot-form');
  const from = rangeForm.locator('select').first();
  const to = rangeForm.locator('select').nth(1);
  await expect.poll(async () => from.locator('option').count()).toBeGreaterThan(1);
  await from.selectOption(chapterId);
  await to.selectOption(chapterId);
  await section.getByRole('button', { name: '解析区间差异' }).click();

  // 解析完成后三类差异各一个分组，每条差异带复选框且默认全部不勾选（D-3=A）
  await expect(section.locator('legend').filter({ hasText: '待增' })).toBeVisible({ timeout: 60_000 });
  const checkboxes = section.getByRole('checkbox');
  const count = await checkboxes.count();
  expect(count).toBeGreaterThan(0);
  for (let index = 0; index < count; index += 1) {
    await expect(checkboxes.nth(index)).not.toBeChecked();
  }
});
