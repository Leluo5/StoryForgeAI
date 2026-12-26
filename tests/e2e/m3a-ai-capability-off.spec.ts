/**
 * 06 域 · 验收批次 B TB.3 —— 能力键关闭态回归（与批次 2 出口判据 2 互证）。
 *
 * 断言（对照 AI 与 Agent 平台规格闭环规划方案 v1.10 §4.9 TB.3 / 批次 2 判据 2）：
 *  1. AI_GENERATION 关闭：editor.aiMenu 默认关 → 章节右键 AI 组不渲染（capabilities.aiMenu=false）。
 *  2. COLLAB_AGENT 关闭：章节「创作工具」页签渲染 agent-wb-off 占位、零请求（分组树/角色/进度副作用被门控）。
 *  3. AI_WORKFLOW_RUN 关闭：工作流管理页工作流卡片无「运行」按钮。
 *  4. ARKCLAW 关闭：ArkClaw 页不发起任何 ai 请求（入口零请求）。
 *
 * 注入口径：
 *  service-only 键（COLLAB_AGENT / AI_WORKFLOW_RUN / ARKCLAW）在 RUNTIME_FLAGS_ENABLED=false 下
 *  /runtime-flags/effective 返回 404 → 前端 serviceFlags 空 → readServiceOnlyFlag 全 false → 门控入口天然关闭。
 *  web-only 键（editor.aiMenu）默认 false。
 *  故本 spec 不注入任何开启态，直接验证默认关闭态。
 *  后端 404（XXX_DISABLED）由 06-capability-switch.e2e-spec.ts 用完整 AppModule 覆盖，与本 spec 互证。
 */
import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { login, loginAndOpenChapter } from './m1-helpers';
import { csrfTokenFromPage } from './m3a-helpers';

test.setTimeout(120_000);

/** 用 API 构造一个已配置远端 workflow_id 的启用工作流（供运行入口断言用） */
async function createWorkflowWithRemoteId(page: Parameters<typeof csrfTokenFromPage>[0], name: string): Promise<void> {
  const token = await csrfTokenFromPage(page);
  const response = await page.request.post('/api/v1/ai-workflows', {
    headers: { 'x-csrf-token': token },
    data: {
      name,
      platform: 'coze',
      platform_config: { workflow_id: `wb-${randomUUID().slice(0, 8)}` },
      llm_config: { model: 'mock-default' }
    }
  });
  expect(response.status()).toBe(201);
}

test.describe('06 域能力键关闭态 · 四页入口零请求（TB.3）', () => {
  test('AI_GENERATION 关闭：章节编辑器右键 AI 组不渲染', async ({ page }) => {
    await login(page);
    const location = await loginAndOpenChapter(page, `TB.3 AI_GEN ${Date.now()}-${randomUUID().slice(0, 8)}`);
    await page.goto(`/works/${location.workId}/write/${location.chapterId}`);

    // editor.aiMenu 默认关（web-only）：右键菜单 AI 组不渲染。
    // 用编辑区上下文菜单触发：右键正文，断言无「AI 生成」「AI 续写」等项。
    const editor = page.locator('.ProseMirror').first();
    await expect(editor).toBeVisible();
    await editor.click({ button: 'right' });
    const menu = page.locator('[role="menu"]').first();
    // 菜单可能因 contextMenu 开而出现；断言 AI 组项不存在（C7：aiMenu 关闭时整组隐藏）
    const aiItems = page.getByRole('menuitem', { name: /AI 生成|AI 续写|AI 扩写|AI 润色/ });
    // 若菜单未渲染（contextMenu 关闭）同样满足「AI 组不存在」；若渲染则 AI 项必须为空
    if (await menu.isVisible().catch(() => false)) {
      await expect(aiItems).toHaveCount(0);
    }
  });

  test('COLLAB_AGENT 关闭：创作工具页签渲染占位且零请求', async ({ page }) => {
    const location = await loginAndOpenChapter(page, `TB.3 COLLAB ${Date.now()}-${randomUUID().slice(0, 8)}`);
    await page.goto(`/works/${location.workId}/write/${location.chapterId}`);

    // 拦截 06 域请求，断言零发出。
    // 注：ai-agents（Agent 管理列表，F-18）是独立功能，不受 COLLAB_AGENT 门控；
    // 门控范围是作品级 Agent 工作台专属请求：agent-group / role-progress / agent-provision。
    const collabRequests: string[] = [];
    await page.route('**/api/v1/**', (route) => {
      const url = route.request().url();
      if (/agent-group|role-progress|agent-provision/.test(url)) {
        collabRequests.push(url);
      }
      void route.continue();
    });

    await page.getByRole('button', { name: '创作工具' }).click();
    const off = page.getByTestId('agent-wb-off');
    await expect(off).toBeVisible({ timeout: 15_000 });
    await expect(off).toContainText('COLLAB_AGENT 关闭');

    // 给面板挂载后的副作用一点窗口，确认零 COLLAB_AGENT 相关请求
    await page.waitForTimeout(3_000);
    expect(collabRequests).toHaveLength(0);
  });

  test('AI_WORKFLOW_RUN 关闭：工作流卡片无运行按钮', async ({ page }) => {
    await login(page);
    const workflowName = `TB.3 WF ${randomUUID().slice(0, 6)}`;
    await createWorkflowWithRemoteId(page, workflowName);
    await page.goto('/workflows');
    await expect(page.getByRole('heading', { name: '工作流管理' })).toBeVisible();

    const card = page.locator('article.workflow-card').filter({ hasText: workflowName }).first();
    await expect(card).toBeVisible({ timeout: 15_000 });
    // AI_WORKFLOW_RUN 关闭（service-only → serviceFlags 空）：运行入口不渲染
    await expect(card.getByRole('button', { name: '运行' })).toHaveCount(0);
  });

  test('ARKCLAW 关闭：ArkClaw 页零请求', async ({ page }) => {
    await login(page);
    const arkRequests: string[] = [];
    await page.route('**/api/v1/**', (route) => {
      const url = route.request().url();
      if (/arkclaw|ark-claw/.test(url)) arkRequests.push(url);
      void route.continue();
    });
    await page.goto('/arkclaw');
    await page.waitForTimeout(3_000);
    expect(arkRequests).toHaveLength(0);
  });
});
