// M-Ed-3 T10 诊断：打开基准章节，确认装饰渲染与采集可行性。
// 运行：node scripts/bench-diagnose.mjs
import { chromium } from 'playwright';

const WEB_ORIGIN = process.env.BENCH_WEB_ORIGIN ?? 'http://127.0.0.1:8080';
const CHAPTER_URL = process.env.BENCH_CHAPTER_URL;

if (!CHAPTER_URL) {
  console.error('需要 BENCH_CHAPTER_URL');
  process.exit(1);
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ baseURL: WEB_ORIGIN });
page.on('console', (msg) => { if (msg.type() === 'error') console.log('[console.error]', msg.text()); });
page.on('pageerror', (err) => console.log('[pageerror]', err.message));

// 登录：基准章节受保护，未登录会重定向到登录页。
console.log('登录…');
await page.goto('/');
const loginButton = page.getByRole('button', { name: '登录', exact: true });
const worksHeading = page.getByRole('heading', { name: '作品库', exact: true });
await loginButton.or(worksHeading).first().waitFor({ state: 'visible', timeout: 15_000 });
if (await loginButton.isVisible()) {
  const email = process.env.AUTHOR_EMAIL ?? 'e2e-author@storyforge.test';
  const password = process.env.AUTHOR_PASSWORD ?? 'storyforge-e2e-pass';
  await page.getByLabel('邮箱').fill(email);
  await page.getByLabel('密码').fill(password);
  await loginButton.click();
}
await worksHeading.waitFor({ state: 'visible', timeout: 15_000 });
console.log('已登录，打开基准章节…');
await page.goto(CHAPTER_URL);
await page.locator('.ProseMirror').waitFor({ state: 'visible', timeout: 20_000 });
console.log('编辑器可见');
await page.waitForTimeout(3_000);
const widgetCount = await page.locator('[data-role-mark]').count();
const marked = await page.locator('.role-archived-mark').count();
console.log(`widget=${widgetCount} 命中段=${marked}`);
await page.screenshot({ path: 'test-results/bench-diagnose.png', fullPage: false });
console.log('截图已保存 test-results/bench-diagnose.png');
await browser.close();
