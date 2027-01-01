import { expect, test } from '@playwright/test';
import { login } from './m1-helpers';

// W28 T05/T07 验收：设置页基础 7 项可编辑并保存、高级二次确认后 26 项均可编辑、深链定位、
// 四档视口无横向溢出、键盘可达。开关 FEATURE_SETTINGS_PANEL 在 playwright.config 的 API env 中开启。

test.describe('W28 功能设置页', () => {
  test('基础项可编辑保存、恢复默认，并在四档视口保持可用', async ({ page }) => {
    await login(page);
    await page.goto('/settings');

    await expect(page.getByRole('heading', { name: '设置', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: '基础可调（7）' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '锁定项（32）' })).toBeVisible();

    const card = page.getByRole('article', { name: '自动保存延迟' });
    await expect(card).toBeVisible();
    const input = card.getByRole('spinbutton');
    await expect(input).toHaveValue('300');

    // 键盘可达：聚焦后直接键入，值随输入更新
    await input.focus();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type('500');
    await expect(input).toHaveValue('500');
    await page.getByRole('button', { name: '保存更改' }).click();
    await expect(page.getByText('已保存；设置对新请求生效')).toBeVisible();

    // 恢复默认（DELETE 单项覆盖）
    await card.getByRole('button', { name: '恢复默认' }).click();
    await expect(page.getByText('已恢复默认：自动保存延迟')).toBeVisible();
    await expect(input).toHaveValue('300');

    // 四档视口：卡片仍可见且无横向溢出
    for (const viewport of [
      { width: 375, height: 667 },
      { width: 768, height: 1024 },
      { width: 1280, height: 800 },
      { width: 1440, height: 900 }
    ]) {
      await page.setViewportSize(viewport);
      await expect(card).toBeVisible();
      const noOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1
      );
      expect(noOverflow).toBe(true);
    }
  });

  test('高级参数二次确认后全部可编辑，深链定位与未知键回落', async ({ page }) => {
    await login(page);

    await page.goto('/settings?key=interface.toast_duration_ms');
    const toastCard = page.getByRole('article', { name: '轻提示停留时长' });
    await expect(toastCard).toHaveAttribute('data-highlighted', 'true');

    await page.getByRole('button', { name: '开启高级参数' }).click();
    await expect(page.getByRole('alertdialog', { name: '开启高级参数确认' })).toBeVisible();
    await page.getByRole('button', { name: '确认开启' }).click();
    // W28 P1 全部接线后高级 26 项均为 active（可编辑），知识库相似度项不再是只读样例
    const advancedCard = page.getByRole('article', { name: '自动关联相似度' });
    await expect(advancedCard).toBeVisible();
    await expect(advancedCard.getByRole('spinbutton')).toHaveCount(1);
    await expect(advancedCard.getByText(/现在只展示/)).toHaveCount(0);

    await page.goto('/settings?key=missing.key');
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole('heading', { name: '基础可调（7）' })).toBeVisible();
  });

  // R-2：实验功能分组由 settings.experimental 门禁（服务端未下发时回落本机值）；
  // 切换即时写本机 localStorage，不走「保存更改」流程
  test('实验功能分组：开关开启时可自助切换纯前端能力并恢复默认', async ({ page }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('settings.experimental', '1');
    });
    await login(page);
    await page.goto('/settings');

    const section = page.getByRole('region', { name: '实验功能（23）' });
    await expect(section).toBeVisible();
    await expect(section.getByRole('article')).toHaveCount(23);

    const card = section.getByRole('article', { name: '多页签编辑' });
    const toggle = card.getByRole('checkbox', { name: '多页签编辑' });
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(toggle).toBeChecked();
    expect(await page.evaluate(() => window.localStorage.getItem('editor.multiTab'))).toBe('1');
    // 即时写入：没有产生未保存修改
    await expect(page.getByRole('button', { name: '保存更改' })).toBeDisabled();

    await card.getByRole('button', { name: '恢复默认' }).click();
    await expect(toggle).not.toBeChecked();
    expect(await page.evaluate(() => window.localStorage.getItem('editor.multiTab'))).toBeNull();
  });
});
