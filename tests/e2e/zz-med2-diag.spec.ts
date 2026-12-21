import { expect, test, type Page } from '@playwright/test';
import { loginAndOpenChapter } from './m1-helpers';

// TEMP-DIAG（仅用于定位 med2 1024 档划词浮条偶发缺失，定位后删除）
// 复刻 med2 的前置：填正文 → 建段内选区 → 等已同步；再按 1024/1440 反复建选区，
// 记录 resize / scroll 事件（含尺寸与时间戳）与浮条 DOM 的出现/消失时间线。

const TEXT = '夜色漫过城楼，风里有铁锈与雪的味道。他握紧刀柄，听见远处更鼓敲了三下。';

function installProbe(page: Page): Promise<void> {
  return page.evaluate(() => {
    const host = window as unknown as { __ev?: string[]; __barCount?: number; __t0?: number };
    host.__ev = [];
    host.__t0 = performance.now();
    host.__barCount = document.querySelectorAll('[aria-label="划词快捷操作"]').length;
    const at = (): number => Math.round(performance.now() - (host.__t0 ?? 0));
    window.addEventListener('resize', () => {
      host.__ev?.push(`resize ${window.innerWidth}x${window.innerHeight} cw=${document.documentElement.clientWidth} ch=${document.documentElement.clientHeight} t=${at()}`);
    }, true);
    window.addEventListener('scroll', (event) => {
      const target = event.target as HTMLElement | Document;
      const name = target === document ? 'doc' : ((target as HTMLElement).className || (target as HTMLElement).tagName);
      host.__ev?.push(`scroll ${name} top=${(target as HTMLElement).scrollTop ?? 0} t=${at()}`);
    }, true);
    const observer = new MutationObserver(() => {
      const count = document.querySelectorAll('[aria-label="划词快捷操作"]').length;
      if (count !== host.__barCount) {
        host.__barCount = count;
        host.__ev?.push(`bar=${count} t=${at()}`);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
}

function readState(page: Page, tag: string): Promise<unknown> {
  return page.evaluate((label) => {
    const host = window as unknown as { __ev?: string[] };
    const el = document.querySelector<HTMLElement>('.ProseMirror');
    const sel = window.getSelection();
    return {
      tag: label,
      active: (document.activeElement as HTMLElement | null)?.className ?? null,
      editable: el?.getAttribute('contenteditable') ?? null,
      selText: sel ? sel.toString().slice(0, 20) : null,
      selEmpty: sel ? sel.isCollapsed : null,
      barCount: document.querySelectorAll('[aria-label="划词快捷操作"]').length,
      width: window.innerWidth,
      height: window.innerHeight,
      docH: document.body.scrollHeight,
      events: host.__ev ?? []
    };
  }, tag);
}

test('MED2-DIAG 1024/1440 划词浮条时间线', async ({ page }) => {
  test.setTimeout(300_000);
  await page.addInitScript(() => {
    localStorage.setItem('editor.aiMenu', 'on');
    localStorage.setItem('editor.selectionBar', 'on');
  });
  await loginAndOpenChapter(page, `MED2-DIAG ${Date.now()}`);
  const editor = page.locator('.ProseMirror');
  await expect(editor).toBeEditable();
  await editor.fill(TEXT);
  await editor.click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await expect(page.getByRole('status').filter({ hasText: '已同步' })).toBeVisible({ timeout: 20_000 });

  for (const size of [{ width: 1024, height: 768 }, { width: 1440, height: 900 }]) {
    for (let round = 0; round < 4; round += 1) {
      await installProbe(page);
      await page.setViewportSize(size);
      await page.locator('.ProseMirror').click();
      await page.keyboard.press('Home');
      await page.keyboard.press('Shift+End');
      const at0 = await readState(page, `${size.width}-${round}-now`);
      await page.waitForTimeout(700);
      const at1 = await readState(page, `${size.width}-${round}-after700`);
      console.log(`MED2-DIAG ${JSON.stringify(at0)}`);
      console.log(`MED2-DIAG ${JSON.stringify(at1)}`);
    }
  }
});
