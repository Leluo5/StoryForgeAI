import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { loginAndOpenChapter } from './m1-helpers';

// M5 T05：全页面无障碍扫描（8 个页面）。serious/critical 必须为 0，moderate 记录在报告。
// 覆盖：登录、作品库、写作工作台、知识库、剧情树、角色版图、设置、后台管理。

async function audit(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  await testInfo.attach(`${name}-axe`, {
    body: JSON.stringify(result.violations, null, 2),
    contentType: 'application/json'
  });
  const blocking = result.violations.filter(
    (violation) => violation.impact === 'serious' || violation.impact === 'critical'
  );
  expect(
    blocking.map((violation) => `${violation.id}(${violation.impact}): ${violation.help}`),
    `${name} 存在 serious/critical 无障碍问题`
  ).toEqual([]);
}

test('M5 全页面 axe：8 个页面无 serious/critical', async ({ page }, testInfo) => {
  test.setTimeout(180_000);

  await page.goto('/login');
  await expect(page.getByRole('button', { name: '登录', exact: true })).toBeVisible();
  await audit(page, testInfo, 'login');

  const location = await loginAndOpenChapter(page, `M5 无障碍 ${Date.now()}`);
  await audit(page, testInfo, 'workbench');

  await page.goto('/works');
  await expect(page.getByRole('heading', { name: '作品库', exact: true })).toBeVisible();
  await audit(page, testInfo, 'works');

  await page.goto('/knowledge');
  await expect(page.getByRole('heading', { name: '知识库管理中心', exact: true })).toBeVisible({ timeout: 20_000 });
  await audit(page, testInfo, 'knowledge');

  await page.goto(`/works/${location.workId}/write/${location.chapterId}?tab=plot&panel=plot`);
  await expect(page.locator('.plot-workspace')).toBeVisible({ timeout: 20_000 });
  await audit(page, testInfo, 'plot');

  await page.goto(`/works/${location.workId}/write/${location.chapterId}?tab=roles&panel=role`);
  await expect(page.locator('.character-workspace')).toBeVisible({ timeout: 20_000 });
  await audit(page, testInfo, 'characters');

  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible();
  await audit(page, testInfo, 'settings');

  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: '站点设置', exact: true })).toBeVisible();
  await audit(page, testInfo, 'admin');
});

test('M5 键盘导航：章节树方向键/折叠与焦点可见', async ({ page }) => {
  test.setTimeout(120_000);
  await loginAndOpenChapter(page, `M5 键盘 ${Date.now()}`);
  const tree = page.locator('[data-chapter-tree]').first();
  const toggle = tree.locator('[data-volume-toggle]').first();
  await toggle.focus();
  await expect(toggle).toBeFocused();
  // 浏览器只在键盘模态下匹配 :focus-visible；用 Tab 往返触发键盘模态再断言焦点可见
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(toggle).toBeFocused();
  expect(await toggle.evaluate((element) => element.matches(':focus-visible'))).toBe(true);
  const focusRing = await toggle.evaluate((element) => getComputedStyle(element).boxShadow);
  expect(focusRing).not.toBe('none');

  // ArrowDown 进入章节行，ArrowUp 回到卷行（窗口化后行焦点仍连续）
  await page.keyboard.press('ArrowDown');
  await expect(tree.locator('[data-chapter-link]').first()).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(toggle).toBeFocused();

  // 左右键折叠 / 展开卷，aria-expanded 同步
  await page.keyboard.press('ArrowLeft');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('ArrowRight');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');

  // 设置页 Tab 推出焦点且焦点可见
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible();
  await page.keyboard.press('Tab');
  const focused = page.locator(':focus-visible');
  await expect(focused).toBeVisible();
});
