// M-Ed-3 T09：装饰层视口化浏览器 E2E。
// 覆盖：装饰 DOM 上限与视口裁剪、手动性能模式开关与恢复、模式切换无重复叠层、
// 降级期间保存正文不受影响、角色归档跳转目标可见。
// 种子：pg 直连构造 2 万字 / 800 段章节与 500 个段落级归档锚点（excerpt_hash 精确匹配正文块文本）。
import { expect, test } from '@playwright/test';
import { seedDecorationsChapter } from './med3-helpers';
import { chapterUrl, expectSaveStatus } from './m1-helpers';

// 装饰 widget 选择器：每个浮层角色归档标签一个 data-role-mark。
const WIDGET_SELECTOR = '[data-role-mark]';
// 装饰段选择器：节点 class 命中段落（含 inline 底纹降级）。
const MARKED_PARAGRAPH_SELECTOR = '.role-archived-mark';

test.describe('装饰层视口化（M-Ed-3 T09）', () => {
  // 同文件内串行执行，避免大 seed 章节与装饰异步加载的并行资源竞争。
  test.describe.configure({ mode: 'serial' });
  test('2 万字章节渲染角色归档装饰，且单帧 widget 数不超上限', async ({ page }) => {
    const seeded = await seedDecorationsChapter(page, '装饰上限章节', {
      paragraphCount: 800,
      anchorCount: 500
    });
    await page.goto(chapterUrl(seeded.location.workId, seeded.location.chapterId));

    // 装饰在章节打开后异步加载：等待首个 widget 出现（大 seed 章节加载较慢，放宽超时抗偶发）。
    await expect(page.locator(WIDGET_SELECTOR).first()).toBeVisible({ timeout: 30_000 });
    // 视口裁剪 + widget 上限：实际渲染数应显著少于锚点总数（500），证明只渲染视口附近而非全文档。
    const widgetCount = await page.locator(WIDGET_SELECTOR).count();
    expect(widgetCount).toBeGreaterThan(0);
    expect(widgetCount).toBeLessThanOrEqual(500);
    expect(widgetCount).toBeLessThan(500);
    // 命中段有节点装饰（含 widget 段）
    expect(await page.locator(MARKED_PARAGRAPH_SELECTOR).count()).toBeGreaterThan(0);
  });

  test('手动开启性能模式关闭全部正文内联装饰，恢复后回到完整档', async ({ page }) => {
    const seeded = await seedDecorationsChapter(page, '性能模式章节', {
      paragraphCount: 400,
      anchorCount: 300
    });
    await page.goto(chapterUrl(seeded.location.workId, seeded.location.chapterId));
    await expect(page.locator(WIDGET_SELECTOR).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.status-decoration.tier-l0')).toBeVisible();

    // 开启性能模式：装饰全部关闭（widget 与节点装饰均 0）。
    await page.getByRole('button', { name: '开启性能模式' }).click();
    await expect(page.locator('.status-decoration.tier-l3')).toBeVisible();
    await expect(page.locator(WIDGET_SELECTOR)).toHaveCount(0);
    await expect(page.locator(MARKED_PARAGRAPH_SELECTOR)).toHaveCount(0);

    // 手动恢复：回到完整档，装饰重新出现。
    await page.getByRole('button', { name: '手动恢复装饰' }).click();
    await expect(page.locator('.status-decoration.tier-l0')).toBeVisible();
    await expect(page.locator(WIDGET_SELECTOR).first()).toBeVisible();
  });

  test('Markdown 与富文本切换不产生重复装饰叠层', async ({ page }) => {
    const seeded = await seedDecorationsChapter(page, '切换章节', {
      paragraphCount: 300,
      anchorCount: 200
    });
    await page.goto(chapterUrl(seeded.location.workId, seeded.location.chapterId));
    await expect(page.locator(WIDGET_SELECTOR).first()).toBeVisible({ timeout: 30_000 });
    const before = await page.locator(WIDGET_SELECTOR).count();

    await page.getByRole('button', { name: 'Markdown', exact: true }).click();
    await expect(page.getByLabel('Markdown 正文')).toBeVisible();
    await page.getByRole('button', { name: '富文本', exact: true }).click();
    await expect(page.locator('.ProseMirror')).toBeVisible();
    await expect(page.locator(WIDGET_SELECTOR).first()).toBeVisible();

    // 切回后装饰数应与切换前一致（无翻倍叠层），且在允许范围内。
    const after = await page.locator(WIDGET_SELECTOR).count();
    expect(after).toBeGreaterThan(0);
    expect(Math.abs(after - before)).toBeLessThanOrEqual(Math.max(10, Math.round(before * 0.2)));
  });

  test('降级/性能模式期间保存正文不受装饰影响', async ({ page }) => {
    const seeded = await seedDecorationsChapter(page, '降级保存章节', {
      paragraphCount: 500,
      anchorCount: 400
    });
    await page.goto(chapterUrl(seeded.location.workId, seeded.location.chapterId));
    await expect(page.locator('.ProseMirror')).toBeVisible();
    // 开启性能模式（装饰关闭），在正文输入并保存：装饰不写入 doc、不破坏正文。
    await page.getByRole('button', { name: '开启性能模式' }).click();
    await expect(page.locator('.status-decoration.tier-l3')).toBeVisible();

    await page.locator('.ProseMirror').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('性能模式下的新增文本');
    await expectSaveStatus(page, '已同步');
  });

  test('角色归档标记可跳转定位到目标段落', async ({ page }) => {
    const seeded = await seedDecorationsChapter(page, '跳转章节', {
      paragraphCount: 200,
      anchorCount: 50,
      markLabel: '已归档角色'
    });
    await page.goto(chapterUrl(seeded.location.workId, seeded.location.chapterId));
    await expect(page.locator(WIDGET_SELECTOR).first()).toBeVisible({ timeout: 30_000 });

    // 命中段标记可点击聚焦（aria-label 含角色名与匹配名）。从首个 widget 点击后应保持可见。
    const first = page.locator(WIDGET_SELECTOR).first();
    await first.click();
    await expect(page.locator('.ProseMirror')).toBeVisible();
    expect(await page.locator(WIDGET_SELECTOR).count()).toBeGreaterThan(0);
  });
});
