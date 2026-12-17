import { expect, test } from '@playwright/test';
import { loginAndOpenChapter } from './m1-helpers';

// M3c-12 命令面板 e2e（T06）：CMD-01 双键唤起、CMD-07 视图切换、CMD-09/10 关闭与焦点。
// 依赖数据库与 Redis，本地沙箱不执行，由 CI 运行（旧口径：数据库依赖用例标待 CI）。
test.setTimeout(90_000);

async function enablePalette(page: import('@playwright/test').Page): Promise<void> {
  await page.evaluate(() => localStorage.setItem('palette.enabled', '1'));
  await page.reload();
  await expect(page.locator('.ProseMirror')).toBeVisible();
}

test('命令面板：双键唤起、应用命令执行与焦点归还（CMD-01/07/09/10）', async ({ page }) => {
  await loginAndOpenChapter(page, `M3c-12 命令面板 ${Date.now()}`);
  await enablePalette(page);

  // 主键 Ctrl+K：页面聚焦时 preventDefault 并唤起，输入框自动聚焦
  await page.locator('.ProseMirror').click();
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: '命令面板' });
  await expect(dialog).toBeVisible();
  const input = dialog.getByRole('combobox', { name: '搜索命令' });
  await expect(input).toBeFocused();

  // Esc 关闭并归还焦点到编辑器（CMD-09/10）
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.locator('.ProseMirror')).toBeFocused();

  // 备用键 Ctrl+Shift+P 同样唤起（CMD-01）
  await page.keyboard.press('Control+Shift+P');
  await expect(dialog).toBeVisible();

  // 应用命令：打开创作工具（CMD-07 导航）
  await input.fill('创作工具');
  await dialog.getByRole('option', { name: /打开创作工具/ }).click();
  await expect(page).toHaveURL(/tab=tools/);
  await expect(dialog).toBeHidden();

  // 章节动态项只来自已加载章节：搜索不存在的章节时不出现章节项
  await page.keyboard.press('Control+k');
  await expect(dialog).toBeVisible();
  await input.fill('不存在的章节标题');
  // 空态同时出现在可见提示与 aria-live 播报中：限定到可见空态容器，避免严格模式双命中
  await expect(dialog.locator('.command-palette-empty')).toBeVisible();
  await expect(dialog.locator('.command-palette-empty')).toHaveText('没有匹配的命令');
  await page.keyboard.press('Escape');
});

test('命令面板：palette.enabled 关闭时不监听、不渲染入口（回滚演练）', async ({ page }) => {
  await loginAndOpenChapter(page, `M3c-12 灰度回滚 ${Date.now()}`);
  await expect(page.locator('.ProseMirror')).toBeVisible();

  await expect(page.getByRole('button', { name: '命令面板' })).toHaveCount(0);
  await page.locator('.ProseMirror').click();
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog', { name: '命令面板' })).toHaveCount(0);
});
