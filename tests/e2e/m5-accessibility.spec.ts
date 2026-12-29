import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { login, loginAndOpenChapter } from './m1-helpers';

// M5 T05：全页面无障碍扫描。W3 T3 起阈值收紧为 violations = []（对齐 m1-accessibility 口径）：
// 浅色 12 页面状态 + 深色 11 页面状态 + cURL 弹窗双主题，任何 impact 的违规一律阻断。
// 确需保留的例外必须登记在 A11Y_ALLOWLIST（规则 id + 理由），命中时打印 [W3 allowlist] 供审计；
// 未登记的违规会打印 [W3 阻断明细]（选择器 + HTML + axe 修复摘要）并使用例失败。
// T3 收敛结论：W1 视觉基线 / T1 双主题对比度 / T4 语义修复累计清零后，23 个页面状态实测债务为空，
// 因此 allowlist 初始为空——若未来出现新违规，先修复；确属合理例外才登记并附理由。
// W3 T1 扩展：新增 M5 之后交付的页面（在线体验 / 智能体 / 工作流 / 模型）与 cURL 弹窗双主题。
// 暂缓：/agents/:agentId 详情页需先经接口创建真实角色再建 Agent（外键约束），待补种子助手后纳入。

interface A11yAllowEntry {
  id: string;
  reason: string;
}

const A11Y_ALLOWLIST: A11yAllowEntry[] = [];

async function audit(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  await testInfo.attach(`${name}-axe`, {
    body: JSON.stringify(result.violations, null, 2),
    contentType: 'application/json'
  });
  const allowIds = new Set(A11Y_ALLOWLIST.map((entry) => entry.id));
  const blocking = result.violations.filter((violation) => !allowIds.has(violation.id));
  const allowHits = result.violations.filter((violation) => allowIds.has(violation.id));
  if (allowHits.length > 0) {
    const summary = allowHits
      .map((violation) => {
        const entry = A11Y_ALLOWLIST.find((item) => item.id === violation.id);
        return `${violation.id}(${violation.impact})x${violation.nodes.length}：${entry?.reason ?? ''}`;
      })
      .join('; ');
    console.warn(`[W3 allowlist] ${name}: ${summary}`);
  }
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
    `${name} 存在无障碍违规（W3 T3 起全 impact 阻断；确需保留的例外登记 A11Y_ALLOWLIST 并附理由）`
  ).toEqual([]);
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

test('M5+W3 全页面 axe（浅色）：12 个页面状态无违规', async ({ page }, testInfo) => {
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

test('W3 全页面 axe（深色）：登录后 11 个页面状态无违规', async ({ page }, testInfo) => {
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

test('W3 模型页 cURL 导入弹窗 axe：浅色/深色无违规', async ({ page }, testInfo) => {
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

// W3 T6：T1 新增页面的键盘走查——Tab 进入即聚焦可见可交互元素，且焦点环可见。
// 页面若完全键盘不可达（首个 Tab 无落点）或焦点环缺失，均在此用例失败。
test('W3 键盘走查：新页面 Tab 落点可见且焦点环可见', async ({ page }) => {
  test.setTimeout(180_000);
  await login(page);
  const targets = [
    { path: '/models', heading: '模型管理' },
    { path: '/agents', heading: '智能体管理' },
    { path: '/workflows', heading: '工作流管理' },
    { path: '/experience', heading: '在线体验' },
  ];
  for (const target of targets) {
    await page.goto(target.path);
    await expect(page.getByRole('heading', { name: target.heading, exact: true })).toBeVisible({ timeout: 20_000 });
    await page.keyboard.press('Tab');
    const focused = page.locator(':focus-visible');
    await expect(focused).toBeVisible();
    // 焦点环可见性：outline 或 box-shadow 至少一项非 none（与全站 focus-visible 口径一致）
    const ring = await focused.evaluate((element) => {
      const style = getComputedStyle(element);
      return { outline: style.outlineStyle, shadow: style.boxShadow };
    });
    expect(
      ring.outline !== 'none' || (ring.shadow !== '' && ring.shadow !== 'none'),
      `${target.path} 首个 Tab 焦点缺少可见焦点环（outline=${ring.outline} shadow=${ring.shadow}）`
    ).toBe(true);
  }
});
