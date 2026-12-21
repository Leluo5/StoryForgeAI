import { expect, test, type Page } from '@playwright/test';
import { loginAndOpenChapter } from './m1-helpers';

// TEMP-DIAG（仅用于定位 med2 1024 档划词浮条偶发缺失，定位后删除）
// 记录 resize / scroll 事件（含尺寸与时间戳）与浮条 DOM 出现/消失时间线。

function installProbe(page: Page): Promise<void> {
  return page.evaluate(() => {
    const host = window as unknown as {
      __ev?: string[];
      __barCount?: number;
      __t0?: number;
    };
    host.__ev = [];
    host.__t0 = performance.now();
    host.__barCount = document.querySelectorAll('[aria-label="划词快捷操作"]').length;
    const at = (): number => Math.round(performance.now() - (host.__t0 ?? 0));
    window.addEventListener('resize', () => {
      host.__ev?.push(`resize ${window.innerWidth}x${window.innerHeight} cw=${document.documentElement.clientWidth} t=${at()}`);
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

async function snapshotState(page: Page): Promise<unknown> {
  return page.evaluate(() => {
    const host = window as unknown as { __ev?: string[] };
    const el = document.querySelector<HTMLElement>('.ProseMirror');
    const sel = window.getSelection();
    return {
      active: (document.activeElement as HTMLElement | null)?.className ?? null,
      editable: el?.getAttribute('contenteditable') ?? null,
      selText: sel ? sel.toString() : null,
      selEmpty: sel ? sel.isCollapsed : null,
      barCount: document.querySelectorAll('[aria-label="划词快捷操作"]').length,
      width: window.innerWidth,
      height: window.innerHeight,
      events: host.__ev ?? []
    };
  });
}

test('MED2-DIAG 1024/1440 划词浮条时间线', async ({ page }) => {
  test.setTimeout(240_000);
  await page.addInitScript(() => {
    localStorage.setItem('editor.aiMenu', 'on');
    localStorage.setItem('editor.selectionBar', 'on');
  });
  await loginAndOpenChapter(page, `MED2-DIAG ${Date.now()}`);
  await expect(page.locator('.ProseMirror')).toBeVisible();

  for (const size of [{ width: 1024, height: 768 }, { width: 1440, height: 900 }]) {
    for (let round = 0; round < 4; round += 1) {
      await installProbe(page);
      await page.setViewportSize(size);
      await page.evaluate(() => new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }));
      await page.locator('.ProseMirror').click();
      await page.keyboard.press('Home');
      await page.keyboard.press('Shift+End');
      await page.waitForTimeout(700);
      const state = await snapshotState(page);
      console.log(`MED2-DIAG ${size.width}-${round} ${JSON.stringify(state)}`);
    }
  }
});
