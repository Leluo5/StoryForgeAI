// ============================================================================
// M3c-5 T10 · 生成前知识注入 · 生成确认条浏览器主路径 E2E（门禁 G3）
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §6.3；任务规划 T10 / §3.1
//
// 主路径三段：
//   ① 抽屉「加入生成」→ 工作台生成确认条按加入顺序展示 3 条
//   ② 超过上限（服务端 KNOWLEDGE_INJECTION_MAX_ENTRIES=8）时提示已移除
//   ③ 生成成功后确认条清空消失
//
// 开关口径：前端 knowledge-injection 为 localStorage 本机开关，用 addInitScript
//          在每次新文档（含 SPA 路由后的重载）注入，保证抽屉与工作台的渲染前都已生效。
// 生成落点：确认条「生成」走既有 createAiTask 通路；拦截任务端点返回桩任务，
//          既不消耗真实 LLM，也不改变前端发起与清空的成功判定。
// 顺序口径：确认条文案来自前端本地 selection（按加入顺序）；抽屉列表按更新时间倒序，
//          故点击必须按标题定位而非 nth(index)，否则点到的是最后建的条目。
// ============================================================================
import { expect, test, type Locator, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { e2eEnvironment } from './e2e-env';
import { loginAndOpenChapter, type ChapterLocation } from './m1-helpers';

// 显式桌面视口：工作台顶栏「知识库」触发按钮在窄屏会被折叠进左侧窄轨（CSS 断点）。
test.use({ viewport: { width: 1440, height: 900 } });

const INJECTION_ENTRY_COUNT = 3;
const OVER_LIMIT_COUNT = 10;

/** 生成任务端点：mock 返回桩任务，避免真实 LLM 消耗（route 字符串按 URL 模式匹配，须用正则或函数） */
function stubAiTaskCreation(page: Page, workId: string, chapterId: string): Promise<unknown> {
  return page.route(
    new RegExp(`/works/${workId}/chapters/${chapterId}/ai-tasks$`),
    async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          data: {
            task: {
              id: '00000000-0000-0000-0000-0000000000aa',
              work_id: workId,
              chapter_id: chapterId,
              scope: 'chapter',
              tool: 'continue',
              agent_id: null,
              input_summary: {},
              base_version: 1,
              status: 'queued',
              event_seq: 0,
              result_revision_set_id: null,
              error: null,
              attempts: 0,
              created_by: '00000000-0000-0000-0000-0000000000bb',
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString()
            }
          }
        })
      });
    }
  );
}

/** 打开知识库抽屉并定位到 dialog */
async function openDrawer(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: '知识库' }).click();
  const dialog = page.locator('dialog.kb-drawer');
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * 用粘贴录入端点落一条作品库条目（带 CSRF），返回条目 id。
 * entry_type 显式传 'article'，避免依赖服务端类型判定而让文案断言随判定漂移。
 */
async function createWorkEntry(page: Page, workId: string, title: string): Promise<string> {
  const csrf = (await page.context().cookies()).find((cookie) => cookie.name === 'storyforge_csrf')?.value;
  expect(csrf).toBeTruthy();
  const response = await page.request.post('/api/v1/knowledge/entries', {
    headers: { 'x-csrf-token': csrf },
    data: {
      title,
      entry_type: 'article',
      text: `这是「${title}」的正文素材，用于生成前注入确认条主路径验收。`,
      scope: 'work',
      work_id: workId
    }
  });
  expect(response.status()).toBe(201);
  const body = (await response.json()) as { data: { id: string } };
  return body.data.id;
}

/**
 * 按标题点第 index（从 1 起）张卡片的「加入生成」。
 * 抽屉列表按更新时间倒序，不能用 nth(index) 顺序点，须按标题精确定位，
 * 才能保证「加入顺序 = 确认条展示顺序」这条验收语义成立。
 */
async function clickAddToGeneration(page: Page, dialog: Locator, index: number): Promise<void> {
  // 须 exact：getByLabel/getByRole(name) 默认子串匹配，「素材1」会命中「素材10」
  const button = dialog.getByRole('button', { name: `加入生成 素材${index}`, exact: true });
  await expect(button).toBeVisible();
  await button.click();
}

/**
 * 把本轮条目的正文末尾追加递增字符，使各条目 excerpt 长度严格递增。
 * 服务端 knowledge-injection 按 excerpt 长度升序取 refs（预算降级优先级），
 * 长度相同会退化为 id 顺序；确认条文案顺序取前端本地 selection（加入顺序），
 * 但 refs 解析成功的条数会展示「N 条已解析」，故让长度可区分以便稳定断言。
 */
async function padEntryText(entryIds: string[]): Promise<void> {
  const pool = new Pool({ connectionString: e2eEnvironment().databaseUrl });
  try {
    for (let i = 0; i < entryIds.length; i += 1) {
      await pool.query('UPDATE knowledge_entries SET original_text = original_text || $2 WHERE id = $1', [
        entryIds[i],
        '。'.repeat(i + 1)
      ]);
    }
  } finally {
    await pool.end();
  }
}

async function enterWorkbenchWithFlag(page: Page): Promise<ChapterLocation> {
  await page.addInitScript(() => {
    window.localStorage.setItem('knowledge-injection', '1');
  });
  return loginAndOpenChapter(page, `M3c5 注入 ${Date.now()}`);
}

test('T10 生成确认条：加入生成 → 按加入顺序展示 3 条 → 生成成功后清空', async ({ page }) => {
  const { workId, chapterId } = await enterWorkbenchWithFlag(page);
  expect(await page.evaluate(() => window.localStorage.getItem('knowledge-injection'))).toBe('1');

  const ids: string[] = [];
  for (let i = 0; i < INJECTION_ENTRY_COUNT; i += 1) {
    ids.push(await createWorkEntry(page, workId, `素材${i + 1}`));
  }
  expect(ids).toHaveLength(INJECTION_ENTRY_COUNT);
  await padEntryText(ids);

  const dialog = await openDrawer(page);
  for (let i = 1; i <= INJECTION_ENTRY_COUNT; i += 1) {
    await clickAddToGeneration(page, dialog, i);
  }

  // 关闭抽屉回到工作台：确认条出现，按加入顺序展示 3 条
  await page.getByRole('button', { name: '关闭知识库' }).click();
  const bar = page.getByTestId('generation-bar');
  await expect(bar).toBeVisible();
  const barList = page.getByTestId('generation-bar-list');
  // 每条后带移除按钮（×），文本断言只校验顺序与条目标识
  await expect(barList).toHaveText(/将带入：素材1（article）.*素材2（article）.*素材3（article）/);
  // 注入包解析成功后展示已解析条数（服务端 refs 为升序，但 3 条均在预算内，故为 3）
  await expect(page.getByText('3 条已解析')).toBeVisible();

  // 生成：拦截任务端点，成功后确认条应清空消失
  await stubAiTaskCreation(page, workId, chapterId);
  await bar.getByRole('button', { name: '生成' }).click();
  await expect(bar).not.toBeVisible();
});

test('T10 生成确认条：超过上限保留 8 条并提示已移除', async ({ page }) => {
  const { workId } = await enterWorkbenchWithFlag(page);

  const ids: string[] = [];
  for (let i = 0; i < OVER_LIMIT_COUNT; i += 1) {
    ids.push(await createWorkEntry(page, workId, `素材${i + 1}`));
  }
  expect(ids).toHaveLength(OVER_LIMIT_COUNT);
  await padEntryText(ids);

  const dialog = await openDrawer(page);
  for (let i = 1; i <= OVER_LIMIT_COUNT; i += 1) {
    await clickAddToGeneration(page, dialog, i);
  }

  await page.getByRole('button', { name: '关闭知识库' }).click();
  const bar = page.getByTestId('generation-bar');
  await expect(bar).toBeVisible();
  // 逐条加入时每次溢出只记一条 rejected，故超限提示为「已移除 1 条」；保留数仍为服务端上限 8
  // 须定位到 bar 内，否则 role=status 会命中全局的保存状态 / 装饰级别 / 无障碍播报区
  await expect(bar.getByRole('status')).toHaveText('最多带入 8 条，已移除 1 条');
  // 「清空」入口可见（生成成功后清空为同一清空通路）
  await expect(bar.getByRole('button', { name: '清空待带入条目' })).toBeVisible();
});