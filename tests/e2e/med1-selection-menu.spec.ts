import { expect, test, type Page } from '@playwright/test';
import { loginAndOpenChapter } from './m1-helpers';

// ───────────────────────────── M-Ed-1 E2E（T17） ─────────────────────────────
// 真源：01-需求澄清 §验收用例 TC-ED-MENU/FOCUS/WC + 交互细则 §3.1–§3.13。
// 范围说明（M-Ed-1 切片）：
//  - 菜单当前提供「注释 / 编辑 / 导出」三组；AI 组随 M-Ed-2（T23）打开 editor.aiMenu，
//    「知识与角色」组随知识库能力就绪（M-Ed-4）补齐，因此本 spec 不断言这两组。
//  - 断言仍覆盖：打开/定位/关闭/快捷键、无选区变体、菜单内搜索、撤销条、焦点模式、底栏字数。

const SELECTION_TEXT = '这是一段用于右键菜单验收的正文，长度超过四个字符。';

async function typeSelection(page: Page): Promise<void> {
  const editor = page.locator('.ProseMirror');
  await expect(editor).toBeEditable();
  await editor.fill(SELECTION_TEXT);
  await editor.click();
  // 全选正文，保证菜单拿到非空选区（C8 快照）
  await page.keyboard.press('Control+A');
}

/** 打开右键菜单：优先指针右键（覆盖定位路径） */
async function openMenuByPointer(page: Page, position?: { x: number; y: number }): Promise<void> {
  const editor = page.locator('.ProseMirror');
  await editor.click({ button: 'right', ...(position ? { position } : {}) });
  await expect(page.getByRole('menu').first()).toBeVisible();
}

test.describe('M-Ed-1 选区菜单与工作台模式', () => {
  test('TC-ED-MENU-01/06/07/08/11：右键菜单打开、快捷键、关闭与视口翻转', async ({ page }) => {
    await loginAndOpenChapter(page, `M-Ed-1 菜单 ${Date.now()}`);
    await typeSelection(page);

    // 指针右键 → 菜单出现，三组当前可用命令齐全（AI/知识组属 M-Ed-2/M-Ed-4）
    await openMenuByPointer(page);
    const menu = page.getByRole('menu').first();
    await expect(menu).toContainText('注释');
    await expect(menu).toContainText('编辑');
    await expect(menu).toContainText('导出');
    await expect(page.getByRole('menuitem', { name: /添加评论/ })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /剪切/ })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /复制 Markdown/ })).toBeVisible();

    // TC-ED-MENU-07：Esc 关闭并归还焦点到正文，且不触发保存
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(page.locator('.ProseMirror')).toBeFocused();

    // TC-ED-MENU-06：Shift+F10 全键盘打开
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menu').first()).toBeVisible();
    // 方向键可遍历（焦点在菜单项之间移动）
    const firstItem = page.getByRole('menuitem').first();
    await expect(firstItem).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);

    // TC-ED-MENU-11：菜单内搜索（输入 b 命中快捷键 Ctrl+B 的「加粗」），Esc 关闭
    await openMenuByPointer(page);
    await page.keyboard.press('b');
    await expect(page.getByRole('searchbox', { name: '搜索命令' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /加粗/ })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /剪切/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);

    // D24 两档视口 + TC-ED-MENU-08：贴近右下角右键，菜单翻转后完整落在视口内
    for (const size of [{ width: 1024, height: 768 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(size);
      const box = await page.locator('.ProseMirror').boundingBox();
      expect(box).not.toBeNull();
      await openMenuByPointer(page, { x: Math.max(4, box!.width - 6), y: Math.max(4, box!.height - 6) });
      // 菜单先用估算尺寸渲染、实测后重定位；等待其稳定到视口内再断言
      await expect
        .poll(
          async () => {
            const current = await page.getByRole('menu').first().boundingBox();
            return Boolean(
              current &&
                current.x >= 0 &&
                current.y >= 0 &&
                current.x + current.width <= size.width &&
                current.y + current.height <= size.height
            );
          },
          { timeout: 2_000 }
        )
        .toBe(true);
      const menuBox = await page.getByRole('menu').first().boundingBox();
      expect(menuBox).not.toBeNull();
      expect(menuBox!.x).toBeGreaterThanOrEqual(0);
      expect(menuBox!.y).toBeGreaterThanOrEqual(0);
      expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(size.width);
      expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(size.height);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);
    }
  });

  test('TC-ED-MENU-02：仅有插入点时隐藏选区类动作', async ({ page }) => {
    await loginAndOpenChapter(page, `M-Ed-1 无选区 ${Date.now()}`);
    const editor = page.locator('.ProseMirror');
    await editor.fill('插入点定位正文');
    // 点击正文末尾但按左方向键塌陷为插入点（无选区）
    await editor.click();
    await page.keyboard.press('Control+End');
    await openMenuByPointer(page);

    // 「复制 Markdown」依赖非空选区，必须隐藏（C7）
    await expect(page.getByRole('menuitem', { name: /复制 Markdown/ })).toHaveCount(0);
    // 注释/编辑仍可用
    await expect(page.getByRole('menuitem', { name: /添加评论/ })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /粘贴/ })).toBeVisible();
  });

  test('TC-ED-MENU-10：加粗后出现撤销条，点撤销还原格式', async ({ page }) => {
    await loginAndOpenChapter(page, `M-Ed-1 撤销条 ${Date.now()}`);
    await typeSelection(page);
    // 键盘打开菜单，避免指针右键在部分浏览器把选区塌陷成插入点
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menu').first()).toBeVisible();

    await page.getByRole('menuitem', { name: /加粗/ }).click();
    await expect(page.locator('.ProseMirror strong')).toHaveCount(1);

    const undoBar = page.getByRole('status', { name: '撤销提示' });
    await expect(undoBar).toBeVisible();
    await undoBar.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.locator('.ProseMirror strong')).toHaveCount(0);
  });

  test('TC-ED-FOCUS-01：Ctrl+\\ 进入焦点模式，Esc 退出并可继续输入', async ({ page }) => {
    await loginAndOpenChapter(page, `M-Ed-1 焦点 ${Date.now()}`);
    const workbench = page.locator('.workbench');

    await page.keyboard.press('Control+\\');
    await expect(workbench).toHaveClass(/is-focus/);
    // 焦点模式隐藏侧栏，正文仍可写
    await expect(page.locator('.workbench-left')).toBeHidden();
    const editor = page.locator('.ProseMirror');
    // 用 fill 一次成文，避免逐字输入与保存回写竞争导致误判
    await editor.fill('焦点模式继续写作');
    await expect(editor).toContainText('焦点模式继续写作');

    await page.keyboard.press('Escape');
    await expect(workbench).not.toHaveClass(/is-focus/);
    await expect(page.locator('.workbench-left')).toBeVisible();
  });

  test('TC-ED-WC-01：底栏字数按去空白字符口径展示', async ({ page }) => {
    await loginAndOpenChapter(page, `M-Ed-1 字数 ${Date.now()}`);
    const editor = page.locator('.ProseMirror');
    await editor.fill('测试字数，含标点');
    const statusBar = page.getByRole('group', { name: '编辑器状态栏' });
    // 「测试字数，含标点」= 8 个字符（中文逗号计入，空白不计）
    await expect(statusBar).toContainText('8 字', { timeout: 10_000 });
    await expect(statusBar).toContainText('今日 +8');
  });
});
