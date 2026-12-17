// M-Ed-6 T09：正文批注与知识引用浏览器 E2E。
// 覆盖：
//   1. 开关关闭：panel=annotation 只提示未开启、零 /annotations 请求；直连聚合接口返回 503 ANNOTATION_LAYER_DISABLED；
//   2. 开关打开但灰度关闭（服务端 503）：面板显示后端提示、不渲染边注点；
//   3. 开关打开 + 聚合返回数据：段落边注点计数、四类筛选逐一点击、定位正文跳转。
// 说明：Playwright 的 API webServer 固定 ANNOTATION_LAYER=false（见 playwright.config.ts），
// 因此第 3 条用 page.route 提供聚合响应，专注前端呈现与交互；服务端 503 由第 1/2 条真实链路覆盖。
import { expect, test, type Page } from '@playwright/test';
import { chapterUrl, getServerChapter, login } from './m1-helpers';
import { seedWritingChapter } from './med4-helpers';

const ANNOTATION_FLAG = 'editor.annotationLayer';

const COMMENT_ID = '22222222-2222-4222-8222-222222222222';
const COMMENT_SOURCE_ID = '33333333-3333-4333-8333-333333333333';
const KNOWLEDGE_SOURCE_ID = '44444444-4444-4444-8444-444444444444';
const NOW = '2026-12-17T10:00:00Z';

/** 打开批注页签（关闭态与开启态共用） */
async function openAnnotationPanel(page: Page, workId: string, chapterId: string): Promise<void> {
  const url = chapterUrl(workId, chapterId).replace('panel=chapter', 'panel=annotation');
  await page.goto(url);
}

/** 记录页面发出的批注聚合请求（断言「关闭时不请求」） */
function trackAnnotationRequests(page: Page): string[] {
  const requests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/annotations')) requests.push(request.url());
  });
  return requests;
}

function annotationFixture(pidA: string, pidB: string, chapterId: string) {
  return {
    chapter_id: chapterId,
    chapter_version: 1,
    partial: false,
    truncated: false,
    annotations: [
      {
        id: COMMENT_ID,
        kind: 'comment',
        chapter_id: chapterId,
        anchor: { type: 'paragraph', pid: pidA, excerpt: '林远推门而入，雪落满肩。' },
        source: {
          type: 'comment_thread',
          id: COMMENT_SOURCE_ID,
          label: '编辑意见：开场节奏',
          status: 'open',
          jump: { surface: 'comment', id: COMMENT_SOURCE_ID }
        },
        state: 'active',
        stale: false,
        priority: 'P0',
        form: 'inline',
        updated_at: NOW
      },
      {
        id: KNOWLEDGE_SOURCE_ID,
        kind: 'knowledge_citation',
        chapter_id: chapterId,
        anchor: { type: 'paragraph', pid: pidA, excerpt: '林远推门而入，雪落满肩。' },
        source: {
          type: 'knowledge_entry',
          id: KNOWLEDGE_SOURCE_ID,
          label: '林远人物设定',
          status: 'active',
          jump: { surface: 'knowledge', id: KNOWLEDGE_SOURCE_ID }
        },
        state: 'active',
        stale: false,
        priority: 'P2',
        form: 'gutter',
        updated_at: NOW
      },
      {
        id: '55555555-5555-4555-8555-555555555555',
        kind: 'character_mark',
        chapter_id: chapterId,
        anchor: { type: 'paragraph', pid: pidB, excerpt: '他抬头看向远处。' },
        source: {
          type: 'character',
          id: '66666666-6666-4666-8666-666666666666',
          label: '林远',
          status: 'active',
          jump: { surface: 'character', id: '66666666-6666-4666-8666-666666666666' }
        },
        state: 'active',
        stale: false,
        priority: 'P1',
        form: 'gutter',
        updated_at: NOW
      }
    ]
  };
}

test.describe('M-Ed-6 正文批注与知识引用', () => {
  test.describe.configure({ mode: 'serial' });

  test('开关关闭：批注页签零请求，后端聚合接口返回 503', async ({ page }) => {
    await login(page);
    const seeded = await seedWritingChapter(page, '批注关闭章节', ['林远推门而入，雪落满肩。']);
    const requests = trackAnnotationRequests(page);

    await openAnnotationPanel(page, seeded.location.workId, seeded.location.chapterId);
    await expect(page.getByText('批注功能未开启。').first()).toBeVisible();
    await expect(page.locator('.annotation-gutter')).toHaveCount(0);
    // 给异步副作用留出窗口，确认没有任何聚合请求
    await page.waitForTimeout(800);
    expect(requests).toHaveLength(0);

    const response = await page.request.get(
      `/api/v1/works/${encodeURIComponent(seeded.location.workId)}/chapters/${encodeURIComponent(seeded.location.chapterId)}/annotations`
    );
    expect(response.status()).toBe(503);
    const body = (await response.json()) as { error?: { details?: { code?: string } } };
    expect(body.error?.details?.code).toBe('ANNOTATION_LAYER_DISABLED');
  });

  test('开关打开但灰度关闭：面板展示后端 503 提示，不渲染边注点', async ({ page }) => {
    await page.addInitScript((key: string) => window.localStorage.setItem(key, '1'), ANNOTATION_FLAG);
    await login(page);
    const seeded = await seedWritingChapter(page, '批注灰度关闭章节', ['林远推门而入，雪落满肩。']);
    const requests = trackAnnotationRequests(page);

    await openAnnotationPanel(page, seeded.location.workId, seeded.location.chapterId);
    // 前端确实请求了聚合，并消费了 503 的业务提示
    await expect.poll(() => requests.length).toBeGreaterThan(0);
    await expect(page.getByRole('alert').first()).toContainText('正文批注层未启用');
    await expect(page.locator('.annotation-gutter')).toHaveCount(0);
  });

  test('开关打开：边注点计数、四类筛选与定位正文跳转', async ({ page }) => {
    await page.addInitScript((key: string) => window.localStorage.setItem(key, '1'), ANNOTATION_FLAG);
    await login(page);
    const seeded = await seedWritingChapter(page, '批注交互章节', [
      '林远推门而入，雪落满肩。',
      '他抬头看向远处。'
    ]);
    const chapter = await getServerChapter(page, seeded.location);
    const pids = (chapter.document as unknown as { content?: Array<{ attrs?: { pid?: string } }> }).content
      ?.map((node) => node.attrs?.pid)
      .filter((pid): pid is string => typeof pid === 'string');
    expect(pids?.length).toBeGreaterThanOrEqual(2);
    const [pidA, pidB] = pids as string[];

    await page.route('**/api/v1/works/*/chapters/*/annotations*', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          request_id: 'e2e-annotation',
          data: annotationFixture(pidA!, pidB!, seeded.location.chapterId)
        })
      })
    );
    await openAnnotationPanel(page, seeded.location.workId, seeded.location.chapterId);

    // 每个有批注的段落一个边注点，计数与类型读屏文案正确
    await expect(page.locator(`[data-annotation-pid="${pidA}"]`)).toHaveAttribute(
      'aria-label',
      '本段有 2 条批注：评论 1、知识引用 1'
    );
    await expect(page.locator(`[data-annotation-pid="${pidB}"]`)).toHaveAttribute(
      'aria-label',
      '本段有 1 条批注：角色 1'
    );
    await expect(page.locator('.annotation-gutter')).toHaveCount(2);

    // 页签与面板入口可见
    await expect(page.getByRole('tab', { name: '批注' })).toBeVisible();
    const panel = page.getByRole('region', { name: '批注' });
    await expect(panel.getByRole('status')).toContainText('共 3 条批注');

    // 四类筛选逐一点击：限定到「按类型筛选」组并 exact 匹配，避免命中「引用知识到当前段落」等含相同字的按钮
    const kindFilters = panel.getByRole('group', { name: '按类型筛选' });
    for (const [label, count] of [['全部', 3], ['评论', 1], ['角色', 1], ['知识', 1]] as const) {
      await kindFilters.getByRole('button', { name: label, exact: true }).click();
      await expect(kindFilters.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(panel.getByRole('status')).toContainText(`共 ${count} 条批注`);
    }

    // 定位正文：滚动聚焦到锚点段落，URL 回写 pid 供高亮
    await kindFilters.getByRole('button', { name: '知识', exact: true }).click();
    await panel.getByRole('button', { name: '定位正文' }).click();
    await expect(page).toHaveURL(new RegExp(`pid=${pidA}`));
  });
});
