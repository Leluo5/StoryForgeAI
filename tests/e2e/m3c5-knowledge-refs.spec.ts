// M3c-5 T13 · 知识库引用展示与删除确认 E2E
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §6.4、03-任务规划.md T13
// DoD：D16（删除前列出引用作品名与总次数）、D17（软删响应与预检一致、恢复后计数恢复）、
//      D18（开关关闭时行为与改造前一致）
// 主路径：全局库条目被两个作品引用 → 开启 knowledge-refs 开关 →
//        管理页卡片显示「另有 1 处」→ 删除确认框列出作品名与总次数并提示「可在回收站恢复」→
//        软删后条目退出活跃列表，从回收站恢复后引用计数复原。
import { expect, test, type Locator, type Page } from '@playwright/test';
import { login } from './m1-helpers';

const API = '/api/v1';
/** feature flag 逐键存储（apps/web/src/editor/feature-flags.ts：key 即开关名，值 '1'/'0'） */
const REFS_FLAG_KEY = 'knowledge-refs';
const REFS_FLAG_VALUE = '1';

interface EntrySummary {
  id: string;
  title: string;
  ref_work_count?: number;
}

/** 页内带 CSRF 的 API 调用（响应为 `{ data }` 信封，返回解包后的业务数据） */
async function api(page: Page, method: 'get' | 'post', url: string, body?: unknown): Promise<unknown> {
  const csrf = (await page.context().cookies()).find((cookie) => cookie.name === 'storyforge_csrf')?.value;
  expect(csrf).toBeTruthy();
  const response = await page.request[method](url, {
    headers: { 'x-csrf-token': csrf! },
    ...(body === undefined ? {} : { data: body })
  });
  expect(response.status(), `${method.toUpperCase()} ${url} -> ${response.status()} ${await response.text()}`).toBeLessThan(300);
  const envelope = (await response.json()) as { data: unknown };
  return envelope.data;
}

async function createWork(page: Page, title: string): Promise<string> {
  const body = await api(page, 'post', `${API}/works`, { title, description: 'M3c-5 T13 引用展示 E2E 作品' });
  // createWorkResponseSchema：{ work: Work, first_chapter_id }
  const id = (body as unknown as { work: { id: string } }).work.id;
  expect(id).toBeTruthy();
  return id;
}

/** 全局库录入一条条目（不同步结构化，正文与标题一致便于断言） */
async function createEntry(page: Page, title: string): Promise<string> {
  const body = await api(page, 'post', `${API}/knowledge/entries`, {
    title,
    entry_type: 'inspiration',
    text: `# ${title}\n\n用于验证引用展示与删除预检的正文。`,
    scope: 'global',
    allow_structure: false
  });
  const id = (body as unknown as { id: string }).id;
  expect(id).toBeTruthy();
  return id;
}

/** 为作品批量引用全局条目（M3c-3 T23 引用端点） */
async function referenceEntry(page: Page, workId: string, entryId: string): Promise<void> {
  await api(page, 'post', `${API}/works/${encodeURIComponent(workId)}/knowledge/refs`, { entry_ids: [entryId] });
}

async function findEntry(page: Page, entryId: string): Promise<EntrySummary | undefined> {
  const body = await api(page, 'get', `${API}/knowledge/entries?scope=global&limit=100`);
  const items = (body as unknown as { items: EntrySummary[] }).items ?? [];
  return items.find((item) => item.id === entryId);
}

/** 打开管理页；enableRefs 为 true 时注入前端 feature flag（引用展示受 knowledge-refs 开关控制） */
async function openManager(page: Page, enableRefs: boolean): Promise<void> {
  await page.goto('/knowledge');
  await expect(page.getByRole('heading', { name: '知识库管理中心' })).toBeVisible();
  if (enableRefs) {
    await page.addInitScript(([key, value]) => window.localStorage.setItem(key, value), [REFS_FLAG_KEY, REFS_FLAG_VALUE]);
    await page.reload();
    await expect(page.getByRole('heading', { name: '知识库管理中心' })).toBeVisible();
  }
}

function cardOf(page: Page, title: string): Locator {
  return page.locator('.kb-mgr__card', { hasText: title }).first();
}

test.describe('M3c-5 T13 知识库引用展示与删除确认', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('卡片显示引用提示，删除确认框列出作品名与总次数，恢复后计数复原', async ({ page }) => {
    await login(page);
    const stamp = Date.now();
    const workA = await createWork(page, `T13 引用作品甲 ${stamp}`);
    const workB = await createWork(page, `T13 引用作品乙 ${stamp}`);
    const entryTitle = `T13 被引用条目 ${stamp}`;
    const entryId = await createEntry(page, entryTitle);
    // 两个不同作品引用同一条目 → ref_work_count = 2（卡片显示「另有 1 处」）
    await referenceEntry(page, workA, entryId);
    await referenceEntry(page, workB, entryId);

    await openManager(page, true);

    const card = cardOf(page, entryTitle);
    await expect(card).toBeVisible();
    await expect(card).toContainText('另有 1 处');

    // 删除确认框：列出条目名、总次数、引用作品名，并提示可在回收站恢复
    await card.getByLabel(`选中 ${entryTitle}`).check();
    await page.getByRole('toolbar', { name: '批量操作' }).getByRole('button', { name: '删除' }).click();
    const preview = page.getByTestId('delete-reference-preview');
    await expect(preview).toBeVisible();
    await expect(preview).toContainText(entryTitle);
    await expect(preview).toContainText('可在回收站恢复');
    await expect(preview).toContainText('合计 2 次引用');
    await expect(preview).toContainText(/T13 引用作品甲 \d+（1 次）/);
    await expect(preview).not.toContainText('正在核对引用作品');
    await expect(preview).not.toContainText('引用核对失败');

    // 确认软删除：条目退出活跃列表（软删响应与预检一致）
    await page.getByRole('button', { name: '确认删除' }).click();
    // 定位收敛到「删除完成」status：删除后列表刷新的加载态（kb-mgr__state / sf-spinner）
    // 也是 role=status，CI 较慢时两者短暂并存会触发 strict mode 歧义
    await expect(page.getByRole('status').filter({ hasText: /删除完成/ })).toBeVisible();
    expect(await findEntry(page, entryId)).toBeUndefined();

    // 从回收站恢复（幂等），引用计数复原为 2
    await api(page, 'post', `${API}/knowledge/entries/${encodeURIComponent(entryId)}/restore`);
    const restored = await findEntry(page, entryId);
    expect(restored?.ref_work_count).toBe(2);
  });

  test('开关关闭时不显示引用提示且不渲染预检区（D18）', async ({ page }) => {
    await login(page);
    const stamp = Date.now();
    const workA = await createWork(page, `T13 关闭开关作品 ${stamp}`);
    const entryTitle = `T13 关闭开关条目 ${stamp}`;
    const entryId = await createEntry(page, entryTitle);
    await referenceEntry(page, workA, entryId);

    await openManager(page, false);

    const card = cardOf(page, entryTitle);
    await expect(card).toBeVisible();
    await expect(card).not.toContainText(/另有/);

    await card.getByLabel(`选中 ${entryTitle}`).check();
    await page.getByRole('toolbar', { name: '批量操作' }).getByRole('button', { name: '删除' }).click();
    await expect(page.getByTestId('delete-reference-preview')).toHaveCount(0);
    await page.getByRole('button', { name: '保留' }).click();
  });
});
