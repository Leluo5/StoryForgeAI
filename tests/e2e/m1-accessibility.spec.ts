import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { expectSaveStatus, loginAndOpenChapter } from './m1-helpers';

async function audit(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  // 审计期间禁用过渡/动画：主题与按钮态切换带 120–200ms 过渡，过渡中途取色会得到混合色
  // （例如深色主题切换瞬间 active 模式按钮算出 bg #0eaf7b / fg #2a4d38，对比度 3.35），
  // 造成 color-contrast 偶发误报；禁用过渡不改变最终配色，审计口径不变。
  const styleHandle = await page.addStyleTag({
    content: '*,*::before,*::after{transition:none!important;animation:none!important;}'
  });
  try {
    const result = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    await testInfo.attach(`${name}-axe`, {
      body: JSON.stringify(result.violations, null, 2),
      contentType: 'application/json'
    });
    expect(result.violations).toEqual([]);
  } finally {
    await styleHandle.evaluate((node) => node.remove());
  }
}

test('375/768/1024/1440 layouts keep operations reachable and pass axe in both themes', async ({ page }, testInfo) => {
  await loginAndOpenChapter(page, `M1 无障碍 ${Date.now()}`);
  for (const width of [375, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.reload();
    await expectSaveStatus(page, '已同步');
    const dimensions = await page.evaluate(() => ({
      content: document.documentElement.scrollWidth,
      viewport: window.innerWidth
    }));
    expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport);

    if (width < 768) {
      const trigger = page.getByRole('button', { name: '打开章节导航', exact: true });
      await trigger.click();
      const dialog = page.getByRole('dialog', { name: '章节导航' });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('button', { name: '关闭章节导航' })).toBeFocused();
      await audit(page, testInfo, `${width}-navigation-dialog`);
      await dialog.getByRole('button', { name: '关闭章节导航' }).click();
      await expect(trigger).toBeFocused();
    } else if (width < 1024) {
      // W20 起右栏固定为「推荐/角色/生成/待处理/知识」五个身份，章节信息不再占右栏，
      // 窄屏（768–1023）用 header 的「打开{当前身份}」按钮打开同一面板的 dialog 副本。
      const trigger = page.getByRole('button', { name: '打开推荐', exact: true });
      await trigger.click();
      await expect(page.getByRole('dialog', { name: '推荐' })).toBeVisible();
      await audit(page, testInfo, `${width}-context-dialog`);
      // 右侧栏 dialog 的关闭按钮 aria-label 为「关闭右侧面板」（与 left dialog 的「关闭章节导航」区分）
      await page.getByRole('button', { name: '关闭右侧面板' }).click();
      await expect(trigger).toBeFocused();
    } else {
      await audit(page, testInfo, `${width}-light`);
    }

    const screenshot = testInfo.outputPath(`workbench-${width}.png`);
    await page.screenshot({ path: screenshot, fullPage: true });
    await testInfo.attach(`workbench-${width}`, { path: screenshot, contentType: 'image/png' });
  }

  await page.getByRole('button', { name: '切换深色主题', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await audit(page, testInfo, '1440-dark');
  const chapterLink = page.getByRole('link', { name: '第一章', exact: true });
  await chapterLink.focus();
  await expect(chapterLink).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(chapterLink).toBeFocused();
});
