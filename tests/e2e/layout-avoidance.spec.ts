import { expect, test, type Page } from '@playwright/test';
import { loginAndOpenChapter } from './m1-helpers';

// TC-LAY-001~003 布局避让验收（真源：docs/01-产品与设计/知识库-卷F-工作台智能推荐.md#part-f5-acceptance
//   §五 布局避让；布局避让规则见知识库-卷E-展示与工作台入口.md#part-e4-layout 与
//   编辑器-卷ED0-总览与路线.md#part-ed0-cross）
// 口径：
//   - 编辑器实宽硬下限 480px（data-editor-width 由布局引擎写入根节点）；
//   - 1280–1439 常规桌面：打开知识库抽屉时右栏临时收为条带（40–48px），关闭后恢复展开（TC-LAY-001/003）；
//   - <1280 窄屏：右栏改非模态浮层（0.3 遮罩），编辑器仍可聚焦输入（TC-LAY-002）。

async function openWorkbench(page: Page, title: string, width: number): Promise<void> {
  const { workId, chapterId } = await loginAndOpenChapter(page, title);
  await page.setViewportSize({ width, height: 900 });
  // 固定右栏身份为「推荐」，让「打开推荐」入口与面板标题可确定断言
  await page.goto(`/works/${workId}/write/${chapterId}?tab=manuscript&panel=recommend`);
  await expect(page.locator('.ProseMirror')).toBeVisible();
}

function rightRail(page: Page) {
  return page.locator('.workbench-grid .workbench-right');
}

async function railWidth(page: Page): Promise<number> {
  const box = await rightRail(page).boundingBox();
  return box?.width ?? 0;
}

async function editorWidth(page: Page): Promise<number> {
  return Number(await page.locator('.workbench').getAttribute('data-editor-width') ?? 0);
}

test('TC-LAY-001 互斥或让路：打开知识库抽屉后推荐收为条带，编辑器实宽仍 ≥480', async ({ page }) => {
  test.setTimeout(180_000);
  await openWorkbench(page, `TC-LAY-001 ${Date.now()}`, 1280);

  // 初始：右栏并排展开，编辑器 ≥480
  await expect(rightRail(page)).toBeVisible();
  await expect.poll(() => railWidth(page)).toBeGreaterThan(200);
  expect(await editorWidth(page)).toBeGreaterThanOrEqual(480);

  // 打开抽屉 → 推荐自动收为条带（40–48px）
  await page.getByRole('button', { name: '知识库', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '知识库' })).toBeVisible();
  await expect(rightRail(page)).toHaveClass(/is-strip/);
  await expect.poll(() => railWidth(page)).toBeLessThanOrEqual(48);
  // 抽屉不占文档流：编辑器实宽仍不低于 480
  expect(await editorWidth(page)).toBeGreaterThanOrEqual(480);
  await expect(page.locator('.ProseMirror')).toBeVisible();
});

test('TC-LAY-002 窄屏：推荐改浮层（遮罩 0.3），编辑器仍可聚焦输入', async ({ page }) => {
  test.setTimeout(180_000);
  await openWorkbench(page, `TC-LAY-002 ${Date.now()}`, 1100);
  // <1280：右栏不再并排占宽，入口改为「打开推荐」
  expect(await editorWidth(page)).toBeGreaterThanOrEqual(480);

  const editor = page.locator('.ProseMirror');
  // 正文首帧是只读（contenteditable=false），此时点击不会聚焦；先等可编辑再交互
  await expect(editor).toHaveAttribute('contenteditable', 'true');
  await editor.click();
  await expect(editor).toBeFocused();

  await page.getByRole('button', { name: '打开推荐', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '推荐' })).toBeVisible();
  await expect(page.getByTestId('right-overlay-scrim')).toBeVisible();

  // 浮层非模态：点正文仍可聚焦并输入
  await editor.click();
  await expect(editor).toBeFocused();
  await page.keyboard.type('LAY002');
  await expect(editor).toContainText('LAY002');

  // Esc 关闭浮层，编辑器保持挂载
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '推荐' })).toBeHidden();
  await expect(editor).toBeVisible();
});

test('TC-LAY-003 关闭恢复：关闭抽屉后推荐恢复用户上次的展开偏好', async ({ page }) => {
  test.setTimeout(180_000);
  await openWorkbench(page, `TC-LAY-003 ${Date.now()}`, 1280);
  await expect.poll(() => railWidth(page)).toBeGreaterThan(200);

  await page.getByRole('button', { name: '知识库', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '知识库' })).toBeVisible();
  await expect.poll(() => railWidth(page)).toBeLessThanOrEqual(48);

  await page.getByRole('button', { name: '关闭知识库' }).click();
  await expect(page.getByRole('dialog', { name: '知识库' })).toBeHidden();
  // 临时让路解除：右栏回到展开态（不是默认收起，也不残留条带）
  await expect(rightRail(page)).not.toHaveClass(/is-strip/);
  await expect.poll(() => railWidth(page)).toBeGreaterThan(200);
  expect(await editorWidth(page)).toBeGreaterThanOrEqual(480);
});
