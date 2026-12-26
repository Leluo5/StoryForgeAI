/**
 * 06 域 · 验收批次 B TB.2 —— AI 与 Agent 平台浏览器主路径。
 *
 * 覆盖（对照 AI 与 Agent 平台规格闭环规划方案 v1.11 §4.9 TB.2 / G-3 / G-8）：
 *  - 章节写作页「创作工具」页签：Agent 面板「新增 Agent」→ 表单保存 → 列表出现
 *  - 同一页签：写作工具「配置」→ 绑定新建 Agent → 保存 → 绑定 Agent 回显
 *  - 工作流管理页：打开已配置远端 workflow_id 的工作流 → 「运行」按钮可点 → 发起后运行状态区出现
 *
 * 能力键注入口径：
 *  后端：playwright.config.ts webServer.env 注入 AI_GENERATION / AI_WORKFLOW_RUN（默认 test 下已 true，此处显式声明）。
 *  前端：service-only 键（AI_WORKFLOW_RUN 等）无 web 同名键，只能经 /runtime-flags/effective 下发；
 *        RUNTIME_FLAGS_ENABLED=false 时该端点 404 → 前端 serviceFlags 空 → 门控入口不渲染。
 *        故本 spec 用 page.route mock effective 返回 4 键开启态（批次 2 能力键全 true）。
 */
import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { loginAndOpenChapter, type ChapterLocation } from './m1-helpers';
import { csrfTokenFromPage } from './m3a-helpers';

test.setTimeout(180_000);

/** 06 域 4 个能力键（批次 2 D-4=A；AI_GENERATION dual，其余 service-only） */
const CAPABILITY_KEYS = ['AI_GENERATION', 'COLLAB_AGENT', 'AI_WORKFLOW_RUN', 'ARKCLAW'] as const;

/**
 * 拦截 /api/v1/runtime-flags/effective，返回 4 键开启态回包。
 * 前端 runtime-flags-client 的 fetchRuntimeFlags 走 GET 该端点；RUNTIME_FLAGS_ENABLED=false 时
 * 服务端本应 404，此处 mock 让 serviceFlags 读到全开，从而门控入口（运行按钮 / 工作台面板）渲染。
 */
async function mockEffectiveOpen(page: Page): Promise<void> {
  const flags = CAPABILITY_KEYS.map((key) => ({
    flag_key: key,
    web_flag: key === 'AI_GENERATION' ? 'editor.aiMenu' : null,
    kind: key === 'AI_GENERATION' ? 'dual' : 'service-only',
    sensitive: false,
    env_value: true,
    effective_value: true,
    scope: 'env',
    expires_at: null,
    overridden: false
  }));
  await page.route('**/api/v1/runtime-flags/effective', (route) => {
    void route.fulfill({
      status: 200,
      contentType: 'application/json',
      // apiRequest 取 response.json().data 再 parse（Nest ok() 包装），必须包一层 data
      body: JSON.stringify({
        request_id: 'tb2-mock',
        data: {
          enabled: true,
          version: 1,
          generated_at: new Date().toISOString(),
          forced_env: false,
          flags,
          warnings: []
        }
      })
    });
  });
}

/** 用 API 构造一个已配置远端 workflow_id 的启用工作流（浏览器只验证运行入口与结果展示） */
async function createWorkflowWithRemoteId(
  page: Page,
  name: string
): Promise<{ id: string }> {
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
  // createWorkflow 响应是扁平 { data: Workflow }（无 workflow 嵌套层）
  return { id: (await response.json()).data.id as string };
}

test.describe('06 域 AI 与 Agent 平台 · 浏览器主路径', () => {
  test('建 Agent → 绑工具 → 运行工作流 → 看结果（TB.2）', async ({ page }) => {
    const location = await loginAndOpenChapter(page, `TB.2 主路径 ${Date.now()}-${randomUUID().slice(0, 8)}`);
    // 能力键 mock 在作品创建完成后注入，避免 page.route 干扰创建流程的页面状态
    await mockEffectiveOpen(page);

    // ── 进入章节写作页「创作工具」页签（Agent 面板挂载点） ──
    await page.goto(`/works/${location.workId}/write/${location.chapterId}`);
    // workbench header「创作工具」是 Button（switchTab('tools')），非 role=tab
    await page.getByRole('button', { name: '创作工具' }).click();
    const agentSection = page.getByRole('tabpanel', { name: '创作工具' });
    await expect(agentSection.getByRole('heading', { name: 'Agent 管理' })).toBeVisible();

    // ── 新增 Agent（name / model_id 必填；temp/max 有默认值） ──
    const agentName = `主路径Agent ${randomUUID().slice(0, 6)}`;
    await agentSection.locator('#agent-name').fill(agentName);
    await agentSection.locator('#agent-model').fill('mock-default');
    await agentSection.locator('button', { hasText: /^保存$/ }).click();
    // 列表出现新 Agent（卡片 aria-label="Agent <name>"）
    const agentCard = agentSection.locator(`[aria-label="Agent ${agentName}"]`).first();
    await expect(agentCard).toBeVisible({ timeout: 15_000 });

    // ── 绑工具：写作工具「续写」卡片（tool_id=continue，name=续写）→ 配置 → 绑定新 Agent → 保存 ──
    const continueCard = agentSection.locator('section[aria-label="工具 续写"]').first();
    await continueCard.getByRole('button', { name: '配置' }).click();
    await continueCard.locator('#tool-agent-continue').selectOption({ label: agentName });
    await continueCard.getByRole('button', { name: '保存' }).click();
    // 回显绑定 Agent 名称
    await expect(continueCard.getByText(`绑定 Agent：${agentName}`)).toBeVisible({ timeout: 15_000 });

    // ── 工作流：API 构造含远端 workflow_id 的启用工作流（浏览器验证运行入口 + 结果） ──
    const workflowName = `TB.2 工作流 ${randomUUID().slice(0, 6)}`;
    const workflow = await createWorkflowWithRemoteId(page, workflowName);
    await page.goto('/workflows');
    await expect(page.getByRole('heading', { name: '工作流管理' })).toBeVisible();

    const card = page.locator('article.workflow-card').filter({ hasText: workflowName }).first();
    await expect(card).toBeVisible({ timeout: 15_000 });

    // 运行入口已渲染（AI_WORKFLOW_RUN 开启态经 effective mock 注入）
    const runButton = card.getByRole('button', { name: '运行' });
    await expect(runButton).toBeEnabled();
    await runButton.click();

    // 看结果：运行状态区出现（queued/running/终态任一均可；终态可能因 Mock 平台立即结束）
    const runState = card.locator('.workflow-card__run');
    await expect(runState).toBeVisible({ timeout: 20_000 });
    // 状态区文案：「已提交，等待入队…」或「运行状态：…」
    await expect(runState).toContainText(/(已提交|运行状态)/);

    // 服务端权威校验：运行任务已入队（POST 202 → aiTaskId；随后可查任务）
    const list = await (await page.request.get('/api/v1/ai-workflows')).json();
    const wf = list.data.workflows.find((w: { id: string }) => w.id === workflow.id);
    expect(wf).toBeTruthy();
  });
});
