import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { login, loginAndOpenChapter } from './m1-helpers';

// W4 T6：reduced-motion 全量核验（W4 波次验收项之一）。
// 用户代理声明 prefers-reduced-motion: reduce 后：
// 1) tokens.css 全局压制块生效——transition / animation 时长均为 0.01ms（.sf-btn 与骨架 shimmer 实测）；
// 2) 动效组件行为正确——works 首载骨架屏保留静止占位（读屏语义在容器 role=status）、
//    kb-drawer（@starting-style 入场）打开后立即完全可见、无渐入中间态；
// 3) 代表页面 axe 不回退——login / workbench（含抽屉开态）/ works（骨架态与列表态）/ knowledge。
// 常规主题下 23 个页面状态的全量 axe 由 m5-accessibility.spec.ts 覆盖（与动效无关），此处不重复。

test.use({ reducedMotion: 'reduce' });

async function auditReduced(page: Page, name: string): Promise<void> {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    result.violations.map((violation) => `${violation.id}(${violation.impact}): ${violation.help}`),
    `${name} 在 reduced-motion 下存在无障碍违规`
  ).toEqual([]);
}

test('W4 reduced-motion：动效压制 + 骨架屏静止占位 + 抽屉立即可见 + axe 不回退', async ({ page }) => {
  test.setTimeout(300_000);

  // 登录页：全局压制块对 .sf-btn 生效（transition-duration 压到 0.01ms；computed 值以秒输出，如 "1e-05s"）
  await page.goto('/login');
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
  const loginBtnTransitionMs =
    (await page
      .getByRole('button', { name: '登录', exact: true })
      .evaluate((element) => parseFloat(getComputedStyle(element).transitionDuration))) * 1000;
  expect(
    loginBtnTransitionMs,
    'reduced-motion 下 .sf-btn 的 transition-duration 应被 tokens.css 全局块压到 0.01ms'
  ).toBeLessThan(1);
  await auditReduced(page, 'reduced-login');

  // 工作台：kb-drawer（@starting-style 入场）打开后立即完全可见，无渐入中间态
  const location = await loginAndOpenChapter(page, `W4 reduced ${Date.now()}`);
  await auditReduced(page, 'reduced-workbench');

  // 窄屏右栏浮层（W4 出入场对称）：打开立即停在入场终态（无滑入中间态），关闭后定时器卸载
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.getByRole('button', { name: '打开推荐' }).click();
  const overlayPanel = page.locator('.workbench-right.is-overlay-panel');
  await expect(overlayPanel).toBeVisible();
  const overlayTransform = await overlayPanel.evaluate((element) => getComputedStyle(element).transform);
  expect(
    overlayTransform === 'none' || overlayTransform.includes('(1, 0, 0, 1, 0, 0)'),
    `reduced-motion 下浮层应立即停留在入场终态（无位移中间态），实际 transform=${overlayTransform}`
  ).toBe(true);
  await overlayPanel.getByRole('button', { name: '关闭右侧面板' }).click();
  // 退场（0.01ms）即时完成，150ms 定时器兜底卸载
  await expect(overlayPanel).toHaveCount(0, { timeout: 2000 });
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.getByRole('button', { name: '知识库', exact: true }).click();
  const drawer = page.locator('dialog.kb-drawer');
  await expect(drawer).toBeVisible();
  const drawerStyle = await drawer.evaluate((element) => {
    const style = getComputedStyle(element);
    return { opacity: style.opacity, transform: style.transform };
  });
  expect(drawerStyle.opacity, 'reduced-motion 下抽屉打开后应立即完全不透明').toBe('1');
  expect(
    drawerStyle.transform,
    'reduced-motion 下抽屉应停留在入场终态 translateX(0)（matrix 恒等）'
  ).toContain('(1, 0, 0, 1, 0, 0)');
  await auditReduced(page, 'reduced-kb-drawer-open');
  await drawer.getByRole('button', { name: '关闭知识库' }).click();
  await expect(drawer).toBeHidden();

  // works 首载骨架屏（W4 T5 新增）：延迟列表接口，骨架窗口内断言静止占位 + 读屏语义 + axe
  await page.route('**/api/v1/works**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 800));
    await route.continue();
  });
  await page.goto('/works');
  const skeletonCards = page.locator('.works-card--skeleton');
  await expect(skeletonCards.first()).toBeVisible();
  expect(await skeletonCards.count(), '骨架卡应与 works-grid 同构占位 4 张').toBe(4);
  await expect(page.getByRole('status', { name: '正在加载作品…' })).toBeAttached();
  const shimmerDurationMs =
    (await skeletonCards
      .first()
      .locator('.works-skeleton-shimmer')
      .first()
      .evaluate((element) => parseFloat(getComputedStyle(element).animationDuration))) * 1000;
  expect(shimmerDurationMs, '骨架 shimmer 在 reduced-motion 下应静止（0.01ms）').toBeLessThan(1);
  await auditReduced(page, 'reduced-works-skeleton');
  // 接口延迟释放后骨架卸载、真实列表接管
  await expect(skeletonCards).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('.works-card').first()).toBeVisible();
  await auditReduced(page, 'reduced-works-list');

  // 知识库页：spinner 循环动画同样被压制，页面正常可用
  await page.goto('/knowledge');
  await expect(page.getByRole('heading', { name: '知识库管理中心', exact: true })).toBeVisible({ timeout: 20_000 });
  await auditReduced(page, 'reduced-knowledge');

  // 依据 W4 T3 口径：抽屉关闭后退场也应即时完成——已由 toBeHidden 断言覆盖（0.01ms 过渡）。
  void location;
});
