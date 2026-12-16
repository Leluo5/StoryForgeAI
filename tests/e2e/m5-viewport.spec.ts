import { expect, test } from '@playwright/test';
import { loginAndOpenChapter } from './m1-helpers';

// M5 T09 / M5-02：四档桌面视口无横向溢出、关键操作可达；Windows 125% 缩放以 CSS zoom 近似冒烟。
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 1024, height: 768 },
  { width: 768, height: 1024 }
];

test('M5 四档视口无横向溢出且编辑器/章节导航可达', async ({ page }) => {
  test.setTimeout(180_000);
  await loginAndOpenChapter(page, `M5 视口 ${Date.now()}`);

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    await page.reload();
    await expect(page.locator('.ProseMirror')).toBeVisible();
    const dimensions = await page.evaluate(() => ({
      content: document.documentElement.scrollWidth,
      viewport: window.innerWidth
    }));
    expect(dimensions.content, `${viewport.width} 宽度出现横向溢出`).toBeLessThanOrEqual(dimensions.viewport);
    if (viewport.width >= 768) {
      await expect(page.locator('[data-chapter-tree]').first()).toBeVisible();
    } else {
      await expect(page.getByRole('button', { name: '打开章节导航', exact: true })).toBeVisible();
    }
  }

  // 125% 缩放的冒烟近似：放大 1.25 后主工作台仍不出现横向溢出
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await expect(page.locator('.ProseMirror')).toBeVisible();
  await page.evaluate(() => { document.body.style.zoom = '1.25'; });
  const zoomed = await page.evaluate(() => ({
    content: document.documentElement.scrollWidth,
    viewport: window.innerWidth
  }));
  expect(zoomed.content, '125% 缩放下出现横向溢出').toBeLessThanOrEqual(zoomed.viewport);
});
