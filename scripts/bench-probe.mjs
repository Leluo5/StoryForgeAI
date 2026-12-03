// M-Ed-3 诊断：定位 bench 采集循环卡点。逐步打印耗时。
import { chromium } from 'playwright';

const WEB_ORIGIN = process.env.BENCH_WEB_ORIGIN ?? 'http://127.0.0.1:8080';
const CHAPTER_URL = process.env.BENCH_CHAPTER_URL;

const t = (label) => `${label} @ ${Date.now()}`;
console.log(t('启动浏览器前'));
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ baseURL: WEB_ORIGIN });
console.log(t('浏览器就绪'));

await page.goto('/');
const loginButton = page.getByRole('button', { name: '登录', exact: true });
const worksHeading = page.getByRole('heading', { name: '作品库', exact: true });
await loginButton.or(worksHeading).first().waitFor({ state: 'visible', timeout: 15_000 });
if (await loginButton.isVisible()) {
  await page.getByLabel('邮箱').fill(process.env.AUTHOR_EMAIL ?? 'e2e-author@storyforge.test');
  await page.getByLabel('密码').fill(process.env.AUTHOR_PASSWORD ?? 'storyforge-e2e-pass');
  await loginButton.click();
}
await worksHeading.waitFor({ state: 'visible', timeout: 15_000 });
console.log(t('已登录'));

await page.goto(CHAPTER_URL);
await page.locator('.ProseMirror').waitFor({ state: 'visible' });
console.log(t('编辑器可见'));

const step0 = Date.now();
const env = await page.evaluate(() => {
  const scroller = document.querySelector('.workbench-center');
  return { maxScroll: scroller ? Math.max(1, scroller.scrollHeight - scroller.clientHeight) : -1, hasScroller: !!scroller };
});
console.log(t(`evaluate(maxScroll) 耗时 ${Date.now() - step0}ms`), JSON.stringify(env));

const step1 = Date.now();
await page.evaluate((scrollTop) => {
  const scroller = document.querySelector('.workbench-center');
  if (!scroller) return;
  scroller.scrollTop = scrollTop;
  scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
}, 100);
console.log(t(`evaluate(滚动) 耗时 ${Date.now() - step1}ms`));

const step2 = Date.now();
await page.waitForTimeout(80);
console.log(t(`waitForTimeout(80) 耗时 ${Date.now() - step2}ms`));

const step3 = Date.now();
const widgetCount = await page.locator('[data-role-mark]').count();
console.log(t(`count(widget) 耗时 ${Date.now() - step3}ms，widget=${widgetCount}`));

await browser.close();
console.log(t('完成'));
