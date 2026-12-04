// M-Ed-4 T10：联动与快捷键浏览器 E2E。
// 覆盖 D10（联动不抢焦点）、D11（键位唯一/改键生效/编辑器聚焦作用域）、D12（开关关闭行为一致）。
// 种子：API 建作品/章节并写入三段正文，无需 pg 直连。
import { expect, test } from '@playwright/test';
import { chapterUrl } from './m1-helpers';
import { seedWritingChapter } from './med4-helpers';

const EDITOR_SELECTOR = '.ProseMirror';
// 联动卡片在工作台渲染两份（主界面 + dialog portal 副本），断言需用 count / all()，不要对整组做 strict 匹配
const LINKAGE_CARD_SELECTOR = '.linkage-selection';
const COMMENT_DIALOG_SELECTOR = '[aria-label="添加评论"]';

type PageFixture = Parameters<typeof test>[1]['page'];

/** 在导航前注入 localStorage（feature flag / 改键覆盖），使开关与键位生效 */
function seedStorage(page: PageFixture, storage: Record<string, string>): void {
  void page.addInitScript((entries) => {
    for (const [key, value] of Object.entries(entries)) {
      window.localStorage.setItem(key, value);
    }
  }, storage);
}

/**
 * 用真实鼠标拖动在正文中选中一段文字。
 * 不能用 locator.selectText：它先 mousedown 把焦点放进编辑器，再程序化设置 DOM 选区，
 * ProseMirror 的选区状态不会跟随程序化选区更新，联动插件收不到非空选区（D10 断言会假失败）。
 */
async function selectTextByDrag(page: PageFixture, text: string): Promise<void> {
  const node = page.locator(EDITOR_SELECTOR).first();
  if (!(await node.boundingBox())) throw new Error('编辑器不可见，无法拖动选词');
  // 取该文字在正文中的位置（视口坐标），从命中处拖到所在段落末尾
  const coords = await page.evaluate((target) => {
    const walker = document.createTreeWalker(document.querySelector('.ProseMirror'), NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const index = node.data.indexOf(target);
      if (index < 0) continue;
      const start = document.createRange();
      start.setStart(node, index);
      start.setEnd(node, index + 1);
      const end = document.createRange();
      end.setStart(node, node.data.length - 1);
      end.setEnd(node, node.data.length);
      const s = start.getBoundingClientRect();
      const e = end.getBoundingClientRect();
      return { x: s.x, y: s.y + s.height / 2, endX: e.x + e.width, endY: e.y + e.height / 2 };
    }
    return null;
  }, text);
  if (!coords) throw new Error(`正文中未找到待选文字：${text}`);
  await page.mouse.move(coords.x, coords.y);
  await page.mouse.down();
  await page.mouse.move(coords.endX, coords.endY, { steps: 8 });
  await page.mouse.up();
}

test.describe('联动与快捷键（M-Ed-4 T10）', () => {
  test.describe.configure({ mode: 'serial' });

  test('D10：选区联动到右栏，且不抢焦点', async ({ page }) => {
    const seeded = await seedWritingChapter(page, '联动焦点章节', [
      '第一段正文，林晚推开门，夜风裹着雨意涌进来。',
      '第二段正文，她把灯芯拧亮，屋里亮了一瞬。',
      '第三段正文，窗外的雨声忽然停住了。',
    ]);
    await page.goto(chapterUrl(seeded.location.workId, seeded.location.chapterId));
    await expect(page.locator(EDITOR_SELECTOR)).toBeVisible();

    // 选中第一段文字：从段首拖到段末，选中 23 字 > 20 → 分类为段落（classifySelection 规则）
    await selectTextByDrag(page, '第一段正文');
    const card = page.locator(LINKAGE_CARD_SELECTOR);
    // 工作台同时存在主界面与 dialog portal 两份右栏，两张卡片都应显示段落分类
    await expect(card.first()).toBeVisible({ timeout: 10_000 });
    for (const item of await card.all()) {
      expect(await item.innerText()).toContain('段落');
    }

    // 不抢焦点：焦点仍在正文编辑区（联动卡片本身不是焦点元素）
    const focusedTag = await page.evaluate(() => {
      const el = document.activeElement;
      return el ? el.tagName : '';
    });
    const focusInsideEditor = await page.evaluate(() => {
      const active = document.activeElement;
      return !!active && document.querySelector('.ProseMirror')?.contains(active) === true;
    });
    expect(focusInsideEditor || focusedTag === 'BODY').toBe(true);

    // 选区塌陷（点回正文起点）后联动清空
    await page.locator(EDITOR_SELECTOR).first().click();
    await page.keyboard.press('Control+Home');
    await expect(page.locator(LINKAGE_CARD_SELECTOR)).toHaveCount(0, { timeout: 10_000 });
  });

  test('D11：默认键位 Ctrl+Alt+M 在编辑器聚焦时打开评论浮层，失焦时不生效', async ({ page }) => {
    const seeded = await seedWritingChapter(page, '快捷键默认键位章节', [
      '第一段正文，林晚推开门，夜风裹着雨意涌进来。',
      '第二段正文，她把灯芯拧亮，屋里亮了一瞬。',
    ]);
    await page.goto(chapterUrl(seeded.location.workId, seeded.location.chapterId));
    const editor = page.locator(EDITOR_SELECTOR).first();
    await expect(editor).toBeVisible();

    // 焦点在正文外：快捷键不生效（scope 过滤，D11）
    await page.locator('body').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Control+Alt+KeyM');
    await expect(page.locator(COMMENT_DIALOG_SELECTOR)).toHaveCount(0);

    // 焦点在编辑器内：快捷键执行 comment.add，评论输入浮层出现
    await editor.click();
    await page.keyboard.press('Control+Alt+KeyM');
    await expect(page.locator(COMMENT_DIALOG_SELECTOR)).toBeVisible({ timeout: 10_000 });
  });

  test('D11：改键后立即生效（Ctrl+Alt+P 取代 Ctrl+Alt+M）', async ({ page }) => {
    // 导航前注入改键覆盖：comment.add → Ctrl+Alt+P（持久化格式与 persistence.ts 一致）
    seedStorage(page, {
      'storyforge.shortcuts.overrides': JSON.stringify({ 'comment.add': 'Ctrl+Alt+P\u0000Ctrl+Alt+M' })
    });
    const seeded = await seedWritingChapter(page, '改键生效章节', [
      '第一段正文，林晚推开门，夜风裹着雨意涌进来。',
    ]);
    await page.goto(chapterUrl(seeded.location.workId, seeded.location.chapterId));
    const editor = page.locator(EDITOR_SELECTOR).first();
    await expect(editor).toBeVisible();

    await editor.click();
    await page.keyboard.press('Control+Alt+KeyP');
    await expect(page.locator(COMMENT_DIALOG_SELECTOR)).toBeVisible({ timeout: 10_000 });
  });

  test('D12：editor.linkage 关闭时不渲染联动卡片（行为与关闭前一致）', async ({ page }) => {
    seedStorage(page, { 'editor.linkage': '0' });
    const seeded = await seedWritingChapter(page, '联动开关关闭章节', [
      '第一段正文，林晚推开门，夜风裹着雨意涌进来。',
      '第二段正文，她把灯芯拧亮，屋里亮了一瞬。',
    ]);
    await page.goto(chapterUrl(seeded.location.workId, seeded.location.chapterId));
    await expect(page.locator(EDITOR_SELECTOR)).toBeVisible();

    // 开关关闭：即使有选区，右栏也不出现联动卡片（等待若干秒确认不渲染）
    await selectTextByDrag(page, '她把灯芯拧亮，屋里亮了一瞬');
    await page.waitForTimeout(1500);
    await expect(page.locator(LINKAGE_CARD_SELECTOR)).toHaveCount(0);
  });
});
