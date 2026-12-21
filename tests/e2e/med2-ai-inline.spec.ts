import { expect, test, type Page } from '@playwright/test';
import { getServerChapter, loginAndOpenChapter, type ChapterLocation } from './m1-helpers';

// ───────────────────────────── M-Ed-2 AI 内联 E2E（T29） ─────────────────────────────
// 真源：01-需求澄清 §验收用例 TC-ED-AI-01/02/07 + D13–D22/D24。
// 环境：API 以 NODE_ENV=test 启动，选区 Provider 固定 Mock（selection-rewrite.provider.ts），
// 不调用真实模型；候选文本确定性生成，可安全断言。
// 开关：通过 init script 打开 editor.aiMenu / editor.selectionBar（默认关）。

const ORIGINAL_TEXT = '夜色漫过城楼，他握紧刀柄，听见远处马蹄声渐近，风里带着血腥气。';

async function enableAiFlags(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('editor.aiMenu', 'on');
    localStorage.setItem('editor.selectionBar', 'on');
    // TEMP-DIAG（med2 定位用，随诊断分支一起丢弃）：记录原始 resize / scroll 事件
    const host = window as unknown as { __sfEvents?: string[] };
    host.__sfEvents = [];
    const rec = (entry: string): void => {
      const list = (host.__sfEvents ??= []);
      list.push(`${Math.round(performance.now())} ${entry}`);
      if (list.length > 200) list.shift();
    };
    window.addEventListener('resize', () => {
      rec(`resize ${window.innerWidth}x${window.innerHeight} cw=${document.documentElement.clientWidth} docH=${document.body.scrollHeight}`);
    }, true);
    window.addEventListener('scroll', (event) => {
      const target = event.target as HTMLElement | Document;
      const name = target === document ? 'doc' : ((target as HTMLElement).className || (target as HTMLElement).tagName);
      rec(`scroll ${name} top=${(target as HTMLElement).scrollTop ?? 0}`);
    }, true);
    window.addEventListener('mousedown', (event) => {
      const t = event.target as HTMLElement | null;
      rec(`mousedown ${t?.className?.toString().slice(0, 40) ?? '?'} ${Math.round(event.clientX)},${Math.round(event.clientY)}`);
    }, true);
    window.addEventListener('keydown', (event) => {
      rec(`keydown ${event.key} target=${(event.target as HTMLElement | null)?.className?.toString().slice(0, 40) ?? '?'}`);
    }, true);
    document.addEventListener('selectionchange', () => {
      const sel = window.getSelection();
      rec(`selectionchange len=${sel ? String(sel).length : 0} collapsed=${sel?.isCollapsed ?? '?'}`);
    }, true);
    window.addEventListener('focusin', (event) => {
      rec(`focusin ${(event.target as HTMLElement | null)?.className?.toString().slice(0, 40) ?? '?'}`);
    }, true);
  });
}

/**
 * 等视口稳定：innerWidth / innerHeight 连续 400ms 不变即视为落定（上限 3s）。
 * 用于 setViewportSize 之后——页面级滚动条出现/消失会再派发一次 resize，
 * 若在这之前就建选区，浮条会按 §3.2「缩放即收起」被清掉。
 */
async function waitForStableViewport(page: Page): Promise<void> {
  try {
    await page.waitForFunction(() => {
      const host = window as unknown as { __viewportStable?: { width: number; height: number; since: number } };
      const state = (host.__viewportStable ??= { width: 0, height: 0, since: 0 });
      const now = performance.now();
      if (state.width !== window.innerWidth || state.height !== window.innerHeight) {
        state.width = window.innerWidth;
        state.height = window.innerHeight;
        state.since = now;
        return false;
      }
      return now - state.since >= 400;
    }, undefined, { timeout: 3000, polling: 100 });
  } catch {
    // 3s 内仍未稳定则继续，由后续断言给出真实结论
  }
}

/** 登录建作品 → 输入正文 → 全选，返回章节定位 */
async function prepareChapter(page: Page, title: string): Promise<{ location: ChapterLocation; editor: ReturnType<Page['locator']> }> {
  await enableAiFlags(page);
  const location = await loginAndOpenChapter(page, title);
  const editor = page.locator('.ProseMirror');
  await expect(editor).toBeEditable();
  await editor.fill(ORIGINAL_TEXT);
  await editor.click();
  // 用段内选择（而非 AllSelection）：浮条取末端坐标更稳定
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  // 等自动保存完成，任务的 base_version 才稳定
  await expect(page.getByRole('status').filter({ hasText: '已同步' })).toBeVisible({ timeout: 20_000 });
  return { location, editor };
}

/** 右键打开菜单并走「润色 → 更网文」子菜单（T23 参数子菜单），返回本次选区任务的 task_id */
async function runPolishFromMenu(page: Page): Promise<string> {
  // 先挂响应等待：创建任务的响应是后续判定的确定信号（task_id 不靠猜、不靠扫列表）
  const created = page.waitForResponse((response) =>
    response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/editor/selection-tasks')
  );
  const editor = page.locator('.ProseMirror');
  await editor.click({ button: 'right' });
  await expect(page.getByRole('menu').first()).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /润色/ })).toBeVisible();

  await page.getByRole('menuitem', { name: /润色/ }).hover();
  await expect(page.getByRole('menuitem', { name: '更网文' })).toBeVisible();
  await page.getByRole('menuitem', { name: '更网文' }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);

  const response = await created;
  expect(response.ok()).toBe(true);
  const body = await response.json() as { data?: { task_id?: string } };
  const taskId = body.data?.task_id;
  if (!taskId) throw new Error('创建选区任务未返回 task_id');
  return taskId;
}

/** 等候选预览出现并返回候选文本：先等本次任务到达 succeeded，再断言预览 */
async function waitCandidate(page: Page, taskId: string): Promise<string> {
  // 轮询任务快照直到 succeeded：生成慢时等待时间随之拉长，而不是靠固定 30 秒兜底；
  // 上限取 45 秒，留出比用例总超时更早失败并给出明确信息
  await expect.poll(async () => {
    const response = await page.request.get(`/api/v1/editor/selection-tasks/${encodeURIComponent(taskId)}`);
    if (!response.ok()) return `http_${response.status()}`;
    const body = await response.json() as { data?: { status?: string } };
    return body.data?.status ?? 'unknown';
  }, { timeout: 45_000, message: '等待选区 AI 任务到达 succeeded' }).toBe('succeeded');

  const preview = page.locator('.ai-candidate-preview');
  await expect(preview).toBeVisible({ timeout: 15_000 });
  const text = (await page.locator('.ai-candidate-text').first().textContent())?.trim() ?? '';
  expect(text.length).toBeGreaterThan(0);
  return text;
}

test.describe('M-Ed-2 AI 内联（T29）', () => {
  test('TC-ED-AI-01 + TC-07：AI 组与参数子菜单、预览不入正文、接受后版本 +1', async ({ page }) => {
    const { location } = await prepareChapter(page, `M-Ed-2 接受 ${Date.now()}`);

    // 右键菜单出现 AI 组四项（中文标签）
    await page.locator('.ProseMirror').click({ button: 'right' });
    const menu = page.getByRole('menu').first();
    await expect(menu).toBeVisible();
    for (const label of [/续写/, /润色/, /扩写 \/ 缩写/, /改写/]) {
      await expect(page.getByRole('menuitem', { name: label })).toBeVisible();
    }
    await page.keyboard.press('Escape');

    const taskId = await runPolishFromMenu(page);
    const candidateText = await waitCandidate(page, taskId);

    // TC-07 / D22：预览只是装饰，接受前服务端正文与版本都不动
    const before = await getServerChapter(page, location);
    expect(JSON.stringify(before.document)).toContain('夜色漫过城楼');

    // TC-ED-AI-01：接受 → 正文来自修订接受，版本 +1
    await page.getByRole('button', { name: '接受候选 1' }).click();
    await expect(page.getByText('已接受 AI 修改，可在版本历史回滚').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.ai-candidate-preview')).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: '已同步' })).toBeVisible({ timeout: 20_000 });

    await expect.poll(async () => {
      const chapter = await getServerChapter(page, location);
      return { version: chapter.version, contains: JSON.stringify(chapter.document).includes(candidateText.slice(0, 8)) };
    }, { timeout: 20_000 }).toEqual({
      version: before.version + 1,
      contains: true
    });
  });

  test('TC-ED-AI-02：拒绝候选后正文逐字不变且预览销毁', async ({ page }) => {
    const { location } = await prepareChapter(page, `M-Ed-2 拒绝 ${Date.now()}`);
    const before = await getServerChapter(page, location);

    const taskId = await runPolishFromMenu(page);
    const candidateText = await waitCandidate(page, taskId);

    // TC-07：切 Markdown 读 doc 模型 —— 预览文本不得进入源文
    await page.getByRole('button', { name: 'Markdown' }).click();
    const source = await page.locator('#markdown-source').inputValue();
    expect(source.trim()).toBe(ORIGINAL_TEXT);
    // 切回富文本后预览应恢复（Decoration 来自 aiPreview props，不随视图重建丢失）
    await page.getByRole('button', { name: '富文本' }).click();
    await expect(page.locator('.ai-candidate-preview')).toBeVisible({ timeout: 15_000 });

    await page.getByRole('button', { name: '拒绝候选 1' }).click();
    await expect(page.locator('.ai-candidate-preview')).toHaveCount(0);

    // 正文与服务端均未变化，版本不推进（候选文本可能复用原文，故用深比较而非子串）
    await expect(page.locator('.ProseMirror')).toContainText('夜色漫过城楼');
    const after = await getServerChapter(page, location);
    expect(after.version).toBe(before.version);
    expect(after.document).toEqual(before.document);
    expect(candidateText.length).toBeGreaterThan(0);
  });

  test('D21 + D24：划词浮条 4 项在 1024/1440 可用，「更多」打开同构菜单且不出视口', async ({ page }) => {
    await prepareChapter(page, `M-Ed-2 浮条 ${Date.now()}`);

    for (const size of [{ width: 1024, height: 768 }, { width: 1440, height: 900 }]) {
      await page.setViewportSize(size);
      // 先等视口落定再建选区（连续 400ms 尺寸不变，上限 3s）：setViewportSize 之后
      // 布局回流还会补发多次 resize。尺寸真变化时浮条按 §3.2 收起是预期行为；
      // 尺寸不变的 resize 已由 SelectionBar 忽略（apps/web/src/editor/selection-bar.tsx）。
      await waitForStableViewport(page);
      // 每档重新建立选区，浮条才会重新出现
      await page.locator('.ProseMirror').click();
      await page.keyboard.press('Home');
      await page.keyboard.press('Shift+End');
      const bar = page.getByRole('toolbar', { name: '划词快捷操作' });
      try {
        await expect(bar).toBeVisible();
      } catch (error) {
        // TEMP-DIAG（med2 定位用，随诊断分支一起丢弃）
        const dump = await page.evaluate(() => {
          const host = window as unknown as { __sfBar?: string[]; __sfEvents?: string[] };
          const el = document.querySelector<HTMLElement>('.ProseMirror');
          const host2 = document.querySelector<HTMLElement>('.role-mark-editor');
          const sel = window.getSelection();
          return {
            size: `${window.innerWidth}x${window.innerHeight}`,
            trace: host.__sfBar ?? [],
            events: host.__sfEvents ?? [],
            barInfo: host2?.dataset.diagBarInfo ?? null,
            viewReady: host2?.dataset.diagViewReady ?? null,
            menu: host2?.dataset.diagMenu ?? null,
            active: (document.activeElement as HTMLElement | null)?.className ?? null,
            editable: el?.getAttribute('contenteditable') ?? null,
            selText: sel ? sel.toString().slice(0, 12) : null,
            selEmpty: sel ? sel.isCollapsed : null,
            docH: document.body.scrollHeight
          };
        });
        console.log(`MED2-FAIL-DIAG ${JSON.stringify(dump)}`);
        throw error;
      }
      // TEMP-DIAG：通过时也把事件轨迹打出来，用于确认是否发生过 dismiss
      console.log(`MED2-OK-TRACE ${JSON.stringify(await page.evaluate(() => {
        const host = window as unknown as { __sfBar?: string[]; __sfEvents?: string[] };
        return { size: `${window.innerWidth}x${window.innerHeight}`, trace: host.__sfBar ?? [], events: host.__sfEvents ?? [] };
      }))}`);
      // W22：每个快捷动作带耗时档位徽标「中」，innerText 为「润色中扩写中缩写中改写中更多」；
      // 按按钮可访问名断言，避免把耗时徽标当成加载态文案。
      for (const label of [/润色/, /扩写/, /缩写/, /改写/]) {
        await expect(bar.getByRole('button', { name: label })).toBeVisible();
      }
      await expect(bar.getByRole('button', { name: /更多操作/ })).toBeVisible();

      const barBox = await bar.boundingBox();
      expect(barBox).not.toBeNull();
      expect(barBox!.x).toBeGreaterThanOrEqual(0);
      expect(barBox!.y).toBeGreaterThanOrEqual(0);
      expect(barBox!.x + barBox!.width).toBeLessThanOrEqual(size.width);

      // 「更多」→ 同构菜单，边界仍在视口内
      await page.getByRole('button', { name: /更多操作/ }).click();
      const menu = page.getByRole('menu').first();
      await expect(menu).toBeVisible();
      const menuBox = await menu.boundingBox();
      expect(menuBox).not.toBeNull();
      expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(size.width);
      expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(size.height);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);
    }
  });
});
