// 接口契约 §5.7.2 / §5.7.4 / §5.7.5 库务任务（K-Agent-2/3）浏览器 E2E
// 覆盖：知识库管理中心三处入口（页头 / 详情「AI 库务」/ 批量工具栏）→ 面板创建任务
//       → 详情展示进度 → 任务列表可见；结果渲染 → apply 勾选字段 → 已消费只读；
//       一致性巡检只读（apply 置灰）→ dismiss 二次确认 → 已驳回只读。
// 约束：不跑真实模型（无凭据时走 Mock/规则 provider），真实 PostgreSQL + Redis + 浏览器。
//
// 已知产品缺陷（本报告 P1-SSE）：`apps/api/src/knowledge/jobs.sse.ts#serializeEvent` 只写
// `data: {"event":…,"seq":…}`，缺契约 §4.5 的 `type` / `job_id` / 顶层 `progress`，前端
// `knowledgeClient.subscribeJobEvents` 按契约解析会丢弃全部帧，面板收不到终态事件。
// 因此本 spec 不依赖实时 SSE 推进：结果与消费态通过「任务列表重新打开」（GET 详情）取得，
// SSE 的组件级处理仍由 `knowledge-job-panel.test.tsx` 覆盖，真实 SSE 缺陷单列报告。
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { login } from './m1-helpers';

test.use({ viewport: { width: 1440, height: 900 } });

/** 取 CSRF token（写请求必须带 x-csrf-token，来源与前端同一 cookie） */
async function csrfToken(page: Page): Promise<string> {
  const cookies = await page.context().cookies();
  const cookie = cookies.find((item) => item.name === 'storyforge_csrf');
  return decodeURIComponent(cookie?.value ?? '');
}

/** 直接用 API 落一条全局库条目（避免依赖录入弹窗的类型判定确认流程） */
async function createEntry(page: Page, title: string, text: string): Promise<string> {
  const response = await page.request.post('/api/v1/knowledge/entries', {
    headers: { 'x-csrf-token': await csrfToken(page) },
    data: { scope: 'global', title, text, entry_type: 'setting', allow_structure: false }
  });
  expect(response.status()).toBe(201);
  const body = (await response.json()) as { data: { id: string } };
  return body.data.id;
}

/** 直接用 API 创建库务任务并等待 Worker 执行完成，返回 job_id */
async function runJobViaApi(
  page: Page,
  input: Record<string, unknown>
): Promise<string> {
  const response = await page.request.post('/api/v1/knowledge/jobs', {
    headers: { 'x-csrf-token': await csrfToken(page) },
    data: input
  });
  expect(response.status()).toBe(202);
  const body = (await response.json()) as { data: { job_id: string } };
  const jobId = body.data.job_id;

  const request: APIRequestContext = page.request;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const detail = await request.get(`/api/v1/knowledge/jobs/${jobId}`);
    expect(detail.status()).toBe(200);
    const payload = (await detail.json()) as { data: { status: string } };
    if (payload.data.status === 'succeeded') return jobId;
    expect(payload.data.status).not.toBe('failed');
    await page.waitForTimeout(500);
  }
  throw new Error(`库务任务未在预期时间内完成：${jobId}`);
}

/** 打开知识库管理中心并按标题过滤到目标条目 */
async function openManagerAt(page: Page, title: string): Promise<void> {
  await page.goto(`/knowledge?q=${encodeURIComponent(title)}`);
  await expect(page.getByRole('heading', { name: '知识库管理中心', level: 1 })).toBeVisible();
}

test('库务任务三处入口 + 面板创建任务（详情展示进度、列表可见）', async ({ page }) => {
  await login(page);
  const title = `库务入口条目 ${Date.now()}`;
  const entryId = await createEntry(
    page,
    title,
    '星海帝国以量子航道立国，量子航道连接三大星区，航道税由潮汐议会掌管。'
  );

  await openManagerAt(page, title);
  const card = page.locator(`article[data-entry-id="${entryId}"]`);
  await expect(card).toBeVisible({ timeout: 20_000 });

  // 入口一：页头「库务任务」
  const header = page.locator('.kb-mgr__header');
  await expect(header.getByRole('button', { name: '库务任务' })).toBeVisible();

  // 入口二：条目详情「AI 库务」
  await card.click();
  const detail = page.getByRole('complementary', { name: '知识条目详情' });
  await expect(detail.getByRole('button', { name: 'AI 库务' })).toBeVisible();

  // 入口三：勾选条目后的批量工具栏「库务任务」
  await page.getByLabel(`选中 ${title}`).check();
  const toolbar = page.getByRole('toolbar', { name: '批量操作' });
  await expect(toolbar.getByRole('button', { name: '库务任务' })).toBeVisible();
  await page.getByLabel(`选中 ${title}`).uncheck();

  // 从页头入口创建任务（条目来自当前选中项，范围沿当前库）
  await header.getByRole('button', { name: '库务任务' }).click();
  const dialog = page.getByRole('dialog', { name: 'AI 库务任务' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('kb-job-create-scope')).toContainText('条目 1 条');
  await dialog.getByLabel('库务工具').selectOption({ label: '类型判定' });
  await dialog.getByRole('button', { name: '创建任务' }).click();

  // 创建后进入详情：展示进度条（progress 来自创建后的 GET；实时 SSE 见文件头缺陷说明）
  await expect(dialog.getByRole('progressbar', { name: '任务进度' })).toBeVisible({ timeout: 20_000 });

  // 返回列表：新任务出现在「最近库务任务」中
  await dialog.getByRole('button', { name: '返回任务列表' }).click();
  await expect(dialog.getByRole('button', { name: '查看任务 类型判定' }).first()).toBeVisible({
    timeout: 20_000
  });
});

test('结果渲染 + apply 字段勾选 + 已消费只读', async ({ page }) => {
  await login(page);
  const title = `库务结果条目 ${Date.now()}`;
  const entryId = await createEntry(
    page,
    title,
    `${title}：星海帝国以量子航道立国，量子航道连接三大星区，航道税由潮汐议会掌管。`
  );
  // 先由 API 创建并跑完同类任务，保证面板列表第一条「类型判定」是本用例的任务
  await runJobViaApi(page, { kind: 'kb.type_detect', entry_id: entryId });

  await openManagerAt(page, title);
  await page.locator(`article[data-entry-id="${entryId}"]`).click();
  await page
    .getByRole('complementary', { name: '知识条目详情' })
    .getByRole('button', { name: 'AI 库务' })
    .click();

  const dialog = page.getByRole('dialog', { name: 'AI 库务任务' });
  const row = dialog.getByRole('button', { name: '查看任务 类型判定' }).first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.click();

  // §5.7.4 结果渲染：类型判定 + result.meta 执行 Agent 侧车
  await expect(dialog.getByText('已完成', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByTestId('job-result')).toContainText('判定类型');
  await expect(dialog.getByTestId('job-result-meta')).toContainText('执行 Agent');

  // apply：字段勾选缺省按 kind 全量（type），提交后转已消费只读
  await expect(dialog.getByLabel('应用字段 类型')).toBeChecked();
  await dialog.getByRole('button', { name: '应用选中字段' }).click();
  await expect(dialog.getByText(/已应用：/)).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByTestId('kb-job-consumed')).toContainText('采纳（已应用）');
  await expect(dialog.getByRole('button', { name: '应用选中字段' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '驳回建议' })).toHaveCount(0);
});

test('一致性巡检只读（apply 置灰）+ dismiss 二次确认后只读', async ({ page }) => {
  await login(page);
  const title = `库务巡检条目 ${Date.now()}`;
  const entryId = await createEntry(page, title, '潮汐议会由七大星区代表组成，掌管航道税与量子航道配额。');
  await runJobViaApi(page, { kind: 'kb.consistency_check', entry_id: entryId });

  await openManagerAt(page, title);
  await page.locator(`article[data-entry-id="${entryId}"]`).click();
  await page
    .getByRole('complementary', { name: '知识条目详情' })
    .getByRole('button', { name: 'AI 库务' })
    .click();

  const dialog = page.getByRole('dialog', { name: 'AI 库务任务' });
  const row = dialog.getByRole('button', { name: '查看任务 一致性巡检' }).first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.click();

  await expect(dialog.getByText('已完成', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByTestId('job-result')).toBeVisible();
  // 只读报告：apply 置灰并说明不可应用
  await expect(dialog.getByTestId('kb-job-not-applicable')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '应用选中字段' })).toBeDisabled();

  // dismiss 需二次确认，确认后转已驳回只读
  await dialog.getByRole('button', { name: '驳回建议' }).click();
  const confirm = dialog.getByRole('alertdialog', { name: '确认驳回建议' });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('不能再次应用');
  await confirm.getByRole('button', { name: '确认驳回' }).click();
  await expect(dialog.getByText('已驳回：该建议不会写入知识库。')).toBeVisible({ timeout: 20_000 });
  await expect(dialog.getByTestId('kb-job-consumed')).toContainText('驳回');
  await expect(dialog.getByRole('button', { name: '驳回建议' })).toHaveCount(0);
});
