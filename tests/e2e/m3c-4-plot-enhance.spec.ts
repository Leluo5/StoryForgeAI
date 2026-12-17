// M3c-4 T16 浏览器 E2E（真实 PostgreSQL + Redis + 浏览器）
// 依据：docs/04-功能交付档案/M3c-4-剧情增强/03-任务规划.md T16；02-技术方案.md §8.3。
// 覆盖：分支切换与挂载点只读 / 版本保存、对比与回滚二次确认 / 推衍角色自动带入与移除 /
//       正文锚点建立、跳转高亮、删段后失效与重新关联 / 375·768·1024·1440 四档与 axe 扫描。
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { replaceDocumentOperations } from '@storyforge/editor-schema';
import {
  expectSaveStatus,
  getServerChapter,
  loginAndOpenChapter,
  type ChapterLocation
} from './m1-helpers';
import { csrfTokenFromPage, resolveVersionConflictIfPresent } from './m3a-helpers';

test.use({ viewport: { width: 1440, height: 900 } });

const part = encodeURIComponent;

interface PlotNodePayload {
  id: string;
  title: string;
  parent_id: string | null;
}

interface PlotTreePayload {
  tree: { id: string; title: string; version: number } | null;
  nodes: PlotNodePayload[];
  links: unknown[];
  groups: unknown[];
  branches?: Array<{ id: string; name: string; parent_branch_id: string | null }>;
  mount_node?: { id: string; title: string } | null;
}

async function apiGet<T>(page: Page, path: string): Promise<T> {
  const response = await page.request.get(`/api/v1${path}`);
  expect(response.ok(), `GET ${path} 返回 ${response.status()}`).toBe(true);
  return (await response.json() as { data: T }).data;
}

async function apiSend<T>(page: Page, method: 'POST' | 'PUT', path: string, data?: unknown): Promise<T> {
  const token = await csrfTokenFromPage(page);
  const response = await page.request.fetch(`/api/v1${path}`, {
    method,
    headers: { 'x-csrf-token': token },
    ...(data === undefined ? {} : { data })
  });
  expect(response.ok(), `${method} ${path} 返回 ${response.status()}`).toBe(true);
  return (await response.json() as { data: T }).data;
}

async function openPlotTab(page: Page): Promise<void> {
  await page.getByRole('group', { name: '创作功能入口' }).getByRole('button', { name: '剧情树' }).click();
  await expect(page).toHaveURL(/tab=plot/);
}

async function readTree(page: Page, workId: string): Promise<PlotTreePayload> {
  return apiGet<PlotTreePayload>(page, `/works/${part(workId)}/plot-tree`);
}

/** 主工作区与检查器共享 store，提示会同时出现；W20 起检查器移入 main，限定剧情工作区本身定位 */
function notice(page: Page, text: string) {
  return page.locator('.plot-workspace').getByRole('status').filter({ hasText: text });
}

async function buildTree(page: Page, firstNodeTitle: string): Promise<void> {
  await openPlotTab(page);
  await page.getByRole('button', { name: '新建空树', exact: true }).click();
  await expect(notice(page, '剧情树已创建').first()).toBeVisible();

  // W20 起节点检查器不再占右栏，随中央剧情页签就地渲染在 aside.plot-tab-inspector
  const aside = page.locator('aside.plot-tab-inspector');
  for (const title of [firstNodeTitle, '转折']) {
    await page.getByRole('button', { name: '新增节点', exact: true }).click();
    await page.getByRole('button', { name: '新节点 来源 手动' }).first().click();
    await aside.getByLabel('标题', { exact: true }).fill(title);
    await aside.getByRole('button', { name: '保存节点' }).click();
    await expect(page.getByRole('button', { name: `${title} 来源 手动` })).toBeVisible();
  }
}

async function audit(page: Page, testInfo: TestInfo, name: string, include?: string): Promise<void> {
  const builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']);
  if (include) builder.include(include);
  const result = await builder.analyze();
  await testInfo.attach(`${name}-axe`, {
    body: JSON.stringify(result.violations, null, 2),
    contentType: 'application/json'
  });
  expect(result.violations).toEqual([]);
}

/** 服务端整篇替换正文（用于让已有锚点指向的段落 pid 消失），返回替换前的版本号 */
async function replaceServerText(page: Page, location: ChapterLocation, text: string): Promise<number> {
  const chapter = await getServerChapter(page, location);
  const replacement = {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }]
  };
  const operations = replaceDocumentOperations(chapter.document, replacement);
  const token = await csrfTokenFromPage(page);
  const response = await page.request.post(
    `/api/v1/works/${part(location.workId)}/chapters/${part(location.chapterId)}/changes`,
    {
      headers: { 'x-csrf-token': token },
      data: {
        change_id: crypto.randomUUID(),
        client_id: crypto.randomUUID(),
        sequence: 1,
        base_version: chapter.version,
        operations
      }
    }
  );
  expect(response.status()).toBe(200);
  return chapter.version;
}

test('switches between main and branch scopes and keeps the mount point read-only', async ({ page }) => {
  const { workId } = await loginAndOpenChapter(page, `M3c4 分支 ${Date.now()}`);
  await buildTree(page, '开端');

  // 只有主线时下拉不出现（label 包裹 select，选项文本会污染可访问名，故直接用 id 定位）
  await expect(page.locator('#plot-branch-scope')).toHaveCount(0);

  // 选中挂载节点 → 新建一级分支
  await page.getByRole('button', { name: '开端 来源 手动' }).click();
  await page.getByRole('button', { name: '新建分支', exact: true }).click();
  const form = page.locator('.plot-branch-form');
  await form.getByLabel('分支名称').fill('支线A');
  await form.getByRole('button', { name: '确定', exact: true }).click();
  await expect(notice(page, '分支「支线A」已创建').first()).toBeVisible();

  const tree = await readTree(page, workId);
  const branch = tree.branches?.find((item) => item.name === '支线A');
  expect(branch, '分支应已写入服务端').toBeTruthy();

  // 切到分支作用域：只读挂载点 + 空画布，主线节点不可见
  const scope = page.locator('#plot-branch-scope');
  await expect(scope.locator('option')).toHaveCount(2);
  await scope.selectOption(branch!.id);
  await expect(page.locator('.plot-mount-card')).toHaveText('挂载点：开端（只读）');
  await expect(page.locator('.plot-canvas-empty')).toBeVisible();
  await expect(page.getByRole('button', { name: '开端 来源 手动' })).toHaveCount(0);

  // 切回主线恢复整树
  await scope.selectOption('main');
  await expect(page.locator('.plot-canvas [data-node-id]')).toHaveCount(2);
  await expect(page.getByRole('button', { name: '开端 来源 手动' })).toBeVisible();
});

test('saves, compares and rolls back plot versions after explicit confirmation', async ({ page }) => {
  const { workId, chapterId } = await loginAndOpenChapter(page, `M3c4 版本 ${Date.now()}`);
  await buildTree(page, '开端');
  const aside = page.locator('aside.workbench-right');

  // W20 起辅助视图不再固定挂在右栏条带，保留深链进入；剧情版本面板深链为 ?tab=plot&panel=plot-version
  await page.goto(`/works/${part(workId)}/write/${part(chapterId)}?tab=plot&panel=plot-version`);
  await expect(page).toHaveURL(/panel=plot-version/);
  await expect(aside.locator('.plot-version-panel')).toBeVisible();

  // V1：两节点结构
  await aside.getByLabel('备注（可选）').fill('初始结构');
  await aside.getByRole('button', { name: '保存版本', exact: true }).click();
  await expect(aside.getByRole('status').filter({ hasText: '版本 V1 已保存' })).toBeVisible();

  // 新增一个节点后保存 V2
  await page.getByRole('button', { name: '新增节点', exact: true }).click();
  await expect(page.locator('.plot-canvas [data-node-id]')).toHaveCount(3);
  await aside.getByLabel('备注（可选）').fill('新增节点');
  await aside.getByRole('button', { name: '保存版本', exact: true }).click();
  await expect(aside.getByRole('status').filter({ hasText: '版本 V2 已保存' })).toBeVisible();

  const v1Row = aside.locator('.plot-version-row').filter({ hasText: 'V1' });
  await expect(v1Row).toHaveCount(1);

  // 对比 V1：当前多出 1 个节点（回滚将删除）
  await v1Row.getByRole('button', { name: '对比', exact: true }).click();
  const diff = aside.getByRole('region', { name: '版本 V1 与当前结构对比' });
  await expect(diff).toBeVisible();
  await expect(diff).toContainText('新增 1 节点');

  // 回滚二次确认：明确提示删除节点与关联锚点
  await v1Row.getByRole('button', { name: '回滚', exact: true }).click();
  const confirm = aside.getByRole('alertdialog', { name: '确认回滚版本' });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText('将删除 1 个节点及其关联锚点');
  await confirm.getByRole('button', { name: '确认回滚', exact: true }).click();
  await expect(aside.getByRole('status').filter({ hasText: /已回滚到版本 V1/ })).toBeVisible();

  const restored = await readTree(page, workId);
  expect(restored.nodes).toHaveLength(2);
  await expect(page.locator('.plot-canvas [data-node-id]')).toHaveCount(2);
});

test('auto-fills the derivation cast from node owners and allows removal', async ({ page }) => {
  const { workId } = await loginAndOpenChapter(page, `M3c4 角色带入 ${Date.now()}`);
  await buildTree(page, '开端');
  const tree = await readTree(page, workId);
  const root = tree.nodes.find((node) => node.title === '开端')!;

  // 预置角色版图角色并挂为节点归属（比 UI 建角色更稳定）
  const character = await apiSend<{ id: string }>(page, 'POST', `/works/${part(workId)}/characters`, {
    name: '林澈',
    aliases: [],
    identity: '归乡剑客',
    faction: '归乡盟',
    occupation: '剑客'
  });
  await apiSend(page, 'PUT', `/works/${part(workId)}/plot-tree/nodes/${part(root.id)}/owners`, {
    owners: [{ character_id: character.id, is_exclusive: false }]
  });

  const aside = page.locator('aside.plot-tab-inspector');
  await page.getByRole('button', { name: '开端 来源 手动' }).click();
  await expect(aside.getByRole('status').filter({ hasText: '已带入 1 人，上限 6' })).toBeVisible();

  const chip = aside.locator('.plot-character-chip').filter({ hasText: '林澈' });
  await expect(chip).toBeVisible();
  await expect(chip).toContainText('归属角色');
  await expect(chip).toContainText('来源：角色版图');

  await chip.getByRole('button', { name: '移除 林澈', exact: true }).click();
  await expect(aside.getByRole('status').filter({ hasText: '已带入 0 人' })).toBeVisible();
});

test('links a paragraph, jumps with highlight, and relinks after the paragraph is deleted', async ({ page }) => {
  const location = await loginAndOpenChapter(page, `M3c4 锚点 ${Date.now()}`);
  const { workId, chapterId } = location;
  const excerpt = '被追杀的林澈逃入客栈。';

  // 先落一篇带固定 pid 的正文：编辑器按服务端文档挂载，段落 pid 与锚点一致才能验证高亮
  const seededPid = crypto.randomUUID();
  const initial = await getServerChapter(page, location);
  const operations = replaceDocumentOperations(initial.document, {
    type: 'doc',
    content: [{ type: 'paragraph', attrs: { pid: seededPid }, content: [{ type: 'text', text: excerpt }] }]
  });
  const seedToken = await csrfTokenFromPage(page);
  const seeded = await page.request.post(
    `/api/v1/works/${part(workId)}/chapters/${part(chapterId)}/changes`,
    {
      headers: { 'x-csrf-token': seedToken },
      data: {
        change_id: crypto.randomUUID(),
        client_id: crypto.randomUUID(),
        sequence: 1,
        base_version: initial.version,
        operations
      }
    }
  );
  expect(seeded.status()).toBe(200);
  await page.goto(`/works/${part(workId)}/write/${part(chapterId)}?tab=manuscript&panel=chapter`);
  await resolveVersionConflictIfPresent(page);
  await expectSaveStatus(page, '已同步');

  const chapter = await getServerChapter(page, location);
  const pid = chapter.document.content?.[0]?.attrs?.pid;
  expect(pid).toBe(seededPid);
  await expect(page.locator('.ProseMirror')).toContainText(excerpt);

  await buildTree(page, '开端');
  await page.getByRole('button', { name: '开端 来源 手动' }).click();

  const aside = page.locator('aside.plot-tab-inspector');
  const anchorSection = aside.getByRole('region', { name: '关联段落' });
  await anchorSection.getByRole('button', { name: '添加关联段落', exact: true }).click();
  // label 包裹 select 时选项文本会污染可访问名，章节/段落按表单内顺序定位
  const anchorForm = anchorSection.locator('.plot-anchor-form');
  await anchorForm.locator('select').first().selectOption(chapterId);
  const paragraphSelect = anchorForm.locator('select').nth(1);
  await expect(paragraphSelect.locator('option')).toHaveCount(2);
  await paragraphSelect.selectOption({ index: 1 });
  await anchorSection.getByRole('button', { name: '建立关联', exact: true }).click();

  await expect(page.getByRole('status').filter({ hasText: '关联段落已添加' }).first()).toBeVisible();
  const anchorItem = anchorSection.locator('.plot-anchor-item');
  await expect(anchorItem).toHaveCount(1);
  await expect(anchorItem).toContainText(excerpt);
  await expect(anchorItem.locator('.plot-anchor-status')).toHaveText('有效');

  // 点击摘要跳回正文并按 pid 高亮
  await anchorItem.locator('.plot-anchor-excerpt').click();
  await expect(page).toHaveURL(new RegExp(`pid=${pid}`));
  await expect(page.locator(`.ProseMirror .editor-pid-highlight`)).toContainText(excerpt);

  // 服务端整篇替换让原段落 pid 消失 → 手动重校验 → 失效
  await replaceServerText(page, location, '另一段正文。');
  const nodeId = (await readTree(page, workId)).nodes.find((node) => node.title === '开端')!.id;
  const validated = await apiSend<{ anchors: Array<{ status: string }> }>(
    page,
    'POST',
    `/works/${part(workId)}/plot-tree/nodes/${part(nodeId)}/text-anchors/validate`
  );
  expect(validated.anchors[0]?.status).toBe('invalid');

  await page.goto(`/works/${part(workId)}/write/${part(chapterId)}?tab=plot&panel=plot`);
  await resolveVersionConflictIfPresent(page);
  await page.getByRole('button', { name: '开端 来源 手动' }).click();

  const invalidItem = aside.getByRole('region', { name: '关联段落' }).locator('.plot-anchor-item');
  await expect(invalidItem).toHaveClass(/is-invalid/);
  await expect(invalidItem.locator('.plot-anchor-status')).toHaveText('段落已删除');

  // 重新关联到新段落：先建新再删旧，成功后恢复有效
  await invalidItem.getByRole('button', { name: '重新关联', exact: true }).click();
  const relinkForm = aside.getByRole('region', { name: '关联段落' }).locator('.plot-anchor-form');
  await expect(relinkForm.getByRole('status')).toContainText('重新关联失效段落');
  const relinkParagraph = relinkForm.locator('select').nth(1);
  await expect(relinkParagraph.locator('option')).toHaveCount(2);
  await relinkParagraph.selectOption({ index: 1 });
  await relinkForm.getByRole('button', { name: '确认重新关联', exact: true }).click();

  await expect(page.getByRole('status').filter({ hasText: '关联段落已重新关联' }).first()).toBeVisible();
  const relinkedItem = aside.getByRole('region', { name: '关联段落' }).locator('.plot-anchor-item');
  await expect(relinkedItem).toHaveCount(1);
  await expect(relinkedItem).toContainText('另一段正文。');
  await expect(relinkedItem.locator('.plot-anchor-status')).toHaveText('有效');
});

test('keeps the plot enhancement workspace usable at 375/768/1024/1440', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const { workId, chapterId } = await loginAndOpenChapter(page, `M3c4 响应式 ${Date.now()}`);
  await buildTree(page, '开端');

  const tree = await readTree(page, workId);
  const root = tree.nodes.find((node) => node.title === '开端')!;
  await apiSend(page, 'POST', `/works/${part(workId)}/plot-tree/branches`, {
    parent_node_id: root.id,
    name: '支线A'
  });
  await apiSend(page, 'POST', `/works/${part(workId)}/plot-tree/versions`, { note: '响应式审计' });

  for (const width of [375, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/works/${part(workId)}/write/${part(chapterId)}?tab=plot&panel=plot`);
    await expect(page.getByRole('toolbar', { name: '剧情工具栏' })).toBeVisible();
    await expect(page.getByRole('application', { name: /剧情画布/ })).toBeVisible();

    // 分支作用域 + 只读挂载点在四档宽度都不产生阻断溢出
    const scope = page.locator('#plot-branch-scope');
    await expect(scope).toBeVisible();
    await scope.selectOption({ label: '支线A' });
    await expect(page.locator('.plot-mount-card')).toBeVisible();

    const dimensions = await page.evaluate(() => ({
      content: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth
    }));
    expect(dimensions.content, `${width}px 出现横向滚动`).toBeLessThanOrEqual(dimensions.viewport + 1);

    if (width === 375 || width === 1440) {
      await audit(page, testInfo, `plot-enhance-${width}`);
      const screenshot = testInfo.outputPath(`plot-enhance-${width}.png`);
      await page.screenshot({ path: screenshot, fullPage: true });
      await testInfo.attach(`plot-enhance-${width}`, { path: screenshot, contentType: 'image/png' });
    }
  }

  // 版本面板单独做一次 a11y 扫描（窄栏列表 + 操作按钮）；W20 起辅助视图走深链进入
  await page.goto(`/works/${part(workId)}/write/${part(chapterId)}?tab=plot&panel=plot-version`);
  const aside = page.locator('aside.workbench-right');
  await expect(aside.locator('.plot-version-row').first()).toBeVisible();
  await audit(page, testInfo, 'plot-version-panel', 'aside.workbench-right');
});
