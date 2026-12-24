import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { loginAndOpenChapter, openPanel, expectPanelText } from './m2-helpers';

// M2 变更协作 E2E：修订→版本→对比→回滚→确认；评论全流程；待办状态机；通知未读/已读。
// 前端评论为手动入口（划词由编辑器选区注入，M2-T11 已注明），E2E 用面板表单走通全流程。
// 待办负责人由面板「负责人」选择器指派（批次 2 T2.3），通知链路不再需要页面内 fetch 造数。

/** 在待办面板「负责人」里选当前作者（D-1=A 下唯一候选），返回选中的选项文本 */
async function pickSelfAsAssignee(page: Page): Promise<string> {
  const select = page.getByLabel('负责人');
  await expect(select).toBeVisible();
  // 候选项来自会话拉取：等「我（显示名）」出现后再选，避免会话未返回时只有「不指派」
  await expect(select.locator('option')).toHaveCount(2);
  const option = await select.locator('option').nth(1).textContent();
  expect(option).toBeTruthy();
  await select.selectOption({ index: 1 });
  return (option ?? '').trim();
}

test.describe('M2 变更协作', () => {
  test('修订→版本→对比→回滚→确认 完整链路', async ({ page }) => {
    const location = await loginAndOpenChapter(page, `M2 修订链路 ${Date.now()}`);

    // 1. 修订面板：创建修订集（来源由服务端固定为 author，客户端不再能自造 actor_type），
    //    状态待处理 → 接受占位操作 → 已解决
    await openPanel(page, '修订');
    await page.getByRole('button', { name: '创建修订集', exact: true }).click();
    await expectPanelText(page, '手工');
    await expectPanelText(page, '待处理');
    await page.getByRole('button', { name: '接受', exact: true }).click();
    await expectPanelText(page, '已解决');

    // 2. 版本面板：创建基线快照 v0 → 推进正文 → 创建 v1 → 对比
    await openPanel(page, '版本');
    await page.getByRole('button', { name: '创建当前版本快照', exact: true }).click();
    // 版本列表项（.version-no）。桌面下右侧栏常驻版本面板可见，dialog 版隐藏，用 :visible 过滤避免 strict 违规
    await expect(page.locator('.version-list .version-no:visible', { hasText: 'v0' })).toBeVisible({ timeout: 15_000 });

    const editor = page.locator('.ProseMirror');
    await expect(editor).toBeEditable();
    await editor.click();
    await editor.pressSequentially('改');
    await expect(page.getByRole('status').filter({ hasText: '已同步' })).toBeVisible({ timeout: 20_000 });

    await page.getByRole('button', { name: '创建当前版本快照', exact: true }).click();
    await expect(page.locator('.version-list .version-no:visible', { hasText: 'v1' })).toBeVisible({ timeout: 15_000 });

    await page.getByLabel('从').selectOption('0');
    await page.getByLabel('到').selectOption('1');
    await page.getByRole('button', { name: '对比', exact: true }).click();
    await expectPanelText(page, /节点变更|正文差异/);

    // 3. 回滚到最高版本（v1，手动快照可回滚）→ 确认 → 生成回滚修订集并推进正文
    await page.getByRole('button', { name: '回滚', exact: true }).first().click();
    await expectPanelText(page, /确认回滚到 v1/);
    await page.getByRole('button', { name: '确认回滚', exact: true }).click();
    // 确认后 dialog 关闭、版本列表刷新（回滚后生成新版本 v2）
    await expect(page.getByRole('dialog', { name: '回滚确认' })).toBeHidden();
    await expect(page.locator('.version-list .version-no:visible', { hasText: 'v2' })).toBeVisible({ timeout: 15_000 });

    expect(location.workId).toBeTruthy();
  });

  test('评论全流程：创建→回复→解决→重开→转待办', async ({ page }) => {
    const location = await loginAndOpenChapter(page, `M2 评论全流程 ${Date.now()}`);
    await openPanel(page, '评论');

    await page.getByLabel('新评论').fill('这是第一条评论');
    await page.getByRole('button', { name: '提交评论', exact: true }).click();
    await expectPanelText(page, '这是第一条评论');

    await page.getByLabel('回复内容').fill('同意');
    await page.getByRole('button', { name: '回复', exact: true }).first().click();
    await expectPanelText(page, '同意');

    await page.getByRole('button', { name: '解决', exact: true }).first().click();
    await expectPanelText(page, '已解决');

    await page.getByRole('button', { name: '重新打开', exact: true }).first().click();
    await expectPanelText(page, '已重新打开');

    // 转待办 → 切到待办面板应出现该评论待办
    await page.getByRole('button', { name: '转待办', exact: true }).first().click();
    await openPanel(page, '待办');
    await expectPanelText(page, '这是第一条评论');

    expect(location.workId).toBeTruthy();
  });

  test('待办状态机流转：open→in_progress→done', async ({ page }) => {
    const location = await loginAndOpenChapter(page, `M2 待办状态机 ${Date.now()}`);
    await openPanel(page, '待办');

    await page.getByLabel('标题').fill('校验回滚边界');
    // 「说明」label 同时存在于 hidden 的 AI 创作面板与当前待办面板，限定可见元素避免 strict 违规
    await page.getByLabel('说明').filter({ visible: true }).fill('待办说明');
    await page.getByRole('button', { name: '创建待办', exact: true }).click();
    await expectPanelText(page, '校验回滚边界');

    // open → in_progress
    await page.getByRole('button', { name: '进行中', exact: true }).first().click();
    await expectPanelText(page, '进行中');
    // in_progress → done
    await page.getByRole('button', { name: '已完成', exact: true }).first().click();
    await expectPanelText(page, '已完成');

    expect(location.workId).toBeTruthy();
  });

  test('待办指派：选负责人 → 创建后提示已通知 → 负责人收到 assign 通知', async ({ page }) => {
    const location = await loginAndOpenChapter(page, `M2 待办指派 ${Date.now()}`);
    const todoTitle = `指派校验待办 ${Date.now()}`;
    await openPanel(page, '待办');

    await page.getByLabel('标题').fill(todoTitle);
    await expect(page.getByLabel('负责人')).toBeVisible();
    const assigneeText = await pickSelfAsAssignee(page);
    await page.getByRole('button', { name: '创建待办', exact: true }).click();
    // 创建成功即提示「已创建并通知负责人」，卡片上负责人显示为「我（显示名）」
    await expect(page.getByRole('status').filter({ hasText: '已创建并通知负责人' })).toBeVisible();
    await expectPanelText(page, `负责人：${assigneeText}`);

    // 通知中心：被指派人（本作者）收到 assign 通知
    await page.getByRole('button', { name: /^通知/ }).click();
    await expectPanelText(page, '通知中心');
    await expect(page.locator('.notice-list').getByText(todoTitle).first()).toBeVisible();
    await expect(page.locator('.notice-type[data-type="assign"]').filter({ hasText: '指派' }).first()).toBeVisible();

    expect(location.workId).toBeTruthy();
  });

  test('通知中心：只读未读 + 类型筛选 + 全部已读', async ({ page }) => {
    const location = await loginAndOpenChapter(page, `M2 通知中心 ${Date.now()}`);
    const todoTitle = `通知筛选待办 ${Date.now()}`;
    // 用面板指派自己 → 产生一条未读 assign 通知（不再靠 fetch 造数）
    await openPanel(page, '待办');
    await page.getByLabel('标题').fill(todoTitle);
    await pickSelfAsAssignee(page);
    await page.getByRole('button', { name: '创建待办', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已创建并通知负责人' })).toBeVisible();

    await page.getByRole('button', { name: /^通知/ }).click();
    await expectPanelText(page, '通知中心');
    await expect(page.locator('.notice-list').getByText(todoTitle).first()).toBeVisible();

    // 只看未读：勾选后仍能看到该条未读通知
    await page.getByLabel('只看未读').check();
    await expect(page.locator('.notice-list').getByText(todoTitle).first()).toBeVisible();

    // 类型筛选：切到「指派」仍可见；切到「系统」时这条不会出现
    await page.getByLabel('通知类型筛选').selectOption('assign');
    await expect(page.locator('.notice-list').getByText(todoTitle).first()).toBeVisible();
    await page.getByLabel('通知类型筛选').selectOption('system');
    await expect(page.locator('.notice-list').getByText(todoTitle)).toHaveCount(0);

    // 全部已读：切回全部类型后清空未读，角标归零
    await page.getByLabel('通知类型筛选').selectOption('all');
    await page.getByLabel('只看未读').uncheck();
    await page.getByRole('button', { name: '全部已读', exact: true }).click();
    await expect(page.getByLabel('0 条未读').first()).toBeVisible();
    await expect(page.getByRole('button', { name: '全部已读', exact: true })).toBeDisabled();

    expect(location.workId).toBeTruthy();
  });

  test('修订面板打开后无严重可访问性违规（axe wcag2aa）', async ({ page }, testInfo) => {
    const location = await loginAndOpenChapter(page, `M2 无障碍 ${Date.now()}`);
    await openPanel(page, '修订');
    await expect(page.getByRole('button', { name: '创建修订集', exact: true })).toBeVisible();
    const result = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    await testInfo.attach('revision-panel-axe', {
      body: JSON.stringify(result.violations, null, 2),
      contentType: 'application/json'
    });
    expect(result.violations).toEqual([]);
    expect(location.workId).toBeTruthy();
  });
});
