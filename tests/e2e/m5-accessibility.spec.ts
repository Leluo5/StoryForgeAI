import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { login, loginAndOpenChapter } from './m1-helpers';

// M5 T05：全页面无障碍扫描。serious/critical 必须为 0，moderate 记录在报告。
// W3 T1 扩展：
// 1. 新增 M5 之后交付的页面：在线体验 / 智能体管理 / 工作流管理 / 模型管理；
// 2. 登录后页面全部补充深色主题扫描（此前仅工作台覆盖深色，见 m1-accessibility.spec.ts）；
// 3. 新增模型页 cURL 导入弹窗态（浅色 + 深色）；
// 4. moderate/minor 不阻断，逐页打印「[W3 债务清单]」摘要，供 W3 T3 收敛（完整 JSON 见附件）。
// 暂缓：/agents/:agentId 详情页需先经接口创建真实角色再建 Agent（外键约束），待补种子助手后纳入。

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
  if (blocking.length > 0) {
    // 阻断明细：目标选择器 + 节点 HTML + axe 修复摘要（含实测前景/背景色），供 CSS 定位
    const detail = blocking
      .map((violation) =>
        `${violation.id}(${violation.impact}) x${violation.nodes.length}\n` +
        violation.nodes
          .slice(0, 5)
          .map((node) =>
            `  - ${node.target.join(' ')}\n    html: ${node.html.slice(0, 140)}\n    ${node.failureSummary?.replace(/\n/g, ' | ').slice(0, 300) ?? ''}`
          )
          .join('\n')
      )
      .join('\n');
    console.warn(`[W3 阻断明细] ${name}:\n${detail}`);
  }
  expect(
    blocking.map((violation) => `${violation.id}(${violation.impact}): ${violation.help}`),
    `${name} 存在 serious/critical 无障碍问题`
  ).toEqual([]);
  const debt = result.violations.filter(
    (violation) => violation.impact !== 'serious' && violation.impact !== 'critical'
  );
  if (debt.length > 0) {
    const summary = debt
      .map((violation) => `${violation.id}(${violation.impact})x${violation.nodes.length}`)
      .join(', ');
    console.warn(`[W3 债务清单] ${name}: ${summary}`);
  }
}

// 直接写 html[data-theme]（与 App 主题状态同一属性、同一生效通道），避免依赖各页面是否存在
// 「切换深色主题」按钮；调用后须立即审计，期间不发生会重挂载应用的路由跳转。
async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await page.evaluate((value) => {
    document.documentElement.setAttribute('data-theme', value);
  }, theme);
}

// 深色切换涉及 120–200ms 颜色过渡，过渡中途取色会产生对比度误报（M1 已确认）；
// page.goto 整页重载会丢失已注入的样式标签，因此每次导航后重新注入（与 m1-accessibility 同一做法）。
async function darkAudit(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.addStyleTag({
    content: '*,*::before,*::after{transition:none!important;animation:none!important;}'
  });
  await setTheme(page, 'dark');
  await audit(page, testInfo, name);
}

test('M5+W3 全页面 axe（浅色）：12 个页面状态无 serious/critical', async ({ page }, testInfo) => {
  test.setTimeout(300_000);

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

  await page.goto('/experience');
  await expect(page.getByRole('heading', { name: '在线体验', exact: true })).toBeVisible({ timeout: 20_000 });
  await audit(page, testInfo, 'experience');

  await page.goto('/agents');
  await expect(page.getByRole('heading', { name: '智能体管理', exact: true })).toBeVisible({ timeout: 20_000 });
  await audit(page, testInfo, 'agents');

  await page.goto('/workflows');
  await expect(page.getByRole('heading', { name: '工作流管理', exact: true })).toBeVisible({ timeout: 20_000 });
  await audit(page, testInfo, 'workflows');

  await page.goto('/models');
  await expect(page.getByRole('heading', { name: '模型管理', exact: true })).toBeVisible({ timeout: 20_000 });
  await audit(page, testInfo, 'models');
});

test('W3 全页面 axe（深色）：登录后 11 个页面状态无 serious/critical', async ({ page }, testInfo) => {
  test.setTimeout(420_000);

  const location = await loginAndOpenChapter(page, `W3 深色无障碍 ${Date.now()}`);
  await darkAudit(page, testInfo, 'dark-workbench');

  await page.goto('/works');
  await expect(page.getByRole('heading', { name: '作品库', exact: true })).toBeVisible();
  await darkAudit(page, testInfo, 'dark-works');

  await page.goto('/knowledge');
  await expect(page.getByRole('heading', { name: '知识库管理中心', exact: true })).toBeVisible({ timeout: 20_000 });
  await darkAudit(page, testInfo, 'dark-knowledge');

  await page.goto(`/works/${location.workId}/write/${location.chapterId}?tab=plot&panel=plot`);
  await expect(page.locator('.plot-workspace')).toBeVisible({ timeout: 20_000 });
  await darkAudit(page, testInfo, 'dark-plot');

  await page.goto(`/works/${location.workId}/write/${location.chapterId}?tab=roles&panel=role`);
  await expect(page.locator('.character-workspace')).toBeVisible({ timeout: 20_000 });
  await darkAudit(page, testInfo, 'dark-characters');

  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible();
  await darkAudit(page, testInfo, 'dark-settings');

  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: '站点设置', exact: true })).toBeVisible();
  await darkAudit(page, testInfo, 'dark-admin');

  await page.goto('/experience');
  await expect(page.getByRole('heading', { name: '在线体验', exact: true })).toBeVisible({ timeout: 20_000 });
  await darkAudit(page, testInfo, 'dark-experience');

  await page.goto('/agents');
  await expect(page.getByRole('heading', { name: '智能体管理', exact: true })).toBeVisible({ timeout: 20_000 });
  await darkAudit(page, testInfo, 'dark-agents');

  await page.goto('/workflows');
  await expect(page.getByRole('heading', { name: '工作流管理', exact: true })).toBeVisible({ timeout: 20_000 });
  await darkAudit(page, testInfo, 'dark-workflows');

  await page.goto('/models');
  await expect(page.getByRole('heading', { name: '模型管理', exact: true })).toBeVisible({ timeout: 20_000 });
  await darkAudit(page, testInfo, 'dark-models');
});

test('W3 模型页 cURL 导入弹窗 axe：浅色/深色无 serious/critical', async ({ page }, testInfo) => {
  test.setTimeout(120_000);

  await login(page);
  await page.goto('/models');
  await expect(page.getByRole('heading', { name: '模型管理', exact: true })).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: '从 cURL 导入' }).click();
  const dialog = page.getByRole('dialog', { name: '从 cURL 导入模型' });
  await expect(dialog).toBeVisible();
  await audit(page, testInfo, 'models-curl-dialog-light');
  await darkAudit(page, testInfo, 'models-curl-dialog-dark');
  await dialog.getByRole('button', { name: '关闭' }).click();
  await expect(dialog).toBeHidden();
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
