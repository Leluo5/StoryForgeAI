// M-Ed-3 T09：装饰层视口化性能基准。
// 独立运行：node scripts/bench-editor-decorations.mjs
// 流程：复用已 seed 的 2 万字 / 500 锚点基准章节 → 启动 API 与 web（若未运行）→
//       打开工作台逐样本滚动采集装饰重建耗时与 FPS → 输出 JSON 到 test-results/。
// 基准章节由 tests/e2e/med3-decorations.spec.ts 生成，须先用
// BENCH_CHAPTER_URL 指向其章节；BENCH_PREPARE=1 可全新建库。
// 依赖 Playwright 的 chromium；未运行服务时自动拉起。
import { chromium } from 'playwright';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const WEB_PORT = Number(process.env.BENCH_WEB_PORT ?? 5173);
const WEB_ORIGIN = `http://127.0.0.1:${WEB_PORT}`;
const API_PORT = Number(process.env.BENCH_API_PORT ?? 3002);
const DB_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/storyforge_e2e';
const PARAGRAPH_COUNT = Number(process.env.BENCH_PARAGRAPHS ?? 800);
const ANCHOR_COUNT = Number(process.env.BENCH_ANCHORS ?? 500);
const SAMPLES = Number(process.env.BENCH_SAMPLES ?? 30);

function log(message) {
  process.stdout.write(`[bench] ${message}\n`);
  // 同步落盘进度，便于在 stdout 被管道缓冲时定位卡点。
  try {
    const progressDir = resolve(root, 'test-results');
    if (!existsSync(progressDir)) mkdirSync(progressDir, { recursive: true });
    appendFileSync(resolve(progressDir, 'bench-progress.log'), `${new Date().toISOString()} ${message}\n`);
  } catch {
    // 进度日志失败不影响基准采集
  }
}

function spawnDetached(command, args, env) {
  const child = spawn(command, args, { cwd: root, env: { ...process.env, ...env }, stdio: 'ignore', shell: process.platform === 'win32' });
  child.unref();
  return child;
}

async function waitFor(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return true;
    } catch {
      // 服务尚未就绪，继续等待
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 500));
  }
  throw new Error(`服务未在 ${timeoutMs}ms 内就绪: ${url}`);
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[index];
}

async function main() {
  // 1) 数据库准备。默认跳过 test:prepare：它会 reset 清空已 seed 的基准章节，
  //    基准章节须复用（先跑 med3-decorations.spec.ts 生成）。
  //    需要全新环境时显式设 BENCH_PREPARE=1。
  if (process.env.BENCH_PREPARE === '1') {
    log('准备测试数据库…');
    const prepare = spawnSync('pnpm', ['--filter', '@storyforge/api', 'test:prepare'], {
      cwd: root,
      env: process.env,
      stdio: 'ignore',
      shell: process.platform === 'win32'
    });
    if (prepare.status !== 0) log('test:prepare 非零（可能库已就绪，继续）');
  } else {
    log('跳过数据库准备（复用已 seed 的基准章节）');
  }

  // 2) 启动 API + web（若未运行）
  const children = [];
  const apiUrl = `http://127.0.0.1:${API_PORT}/api/v1/health`;
  const webOk = await (async () => {
    try {
      const response = await fetch(WEB_ORIGIN);
      return response.ok;
    } catch {
      return false;
    }
  })();
  if (!webOk) {
    log('启动 API 与 web…');
    children.push(spawnDetached('pnpm', ['--filter', '@storyforge/api', 'start'], {
      NODE_ENV: 'test',
      DATABASE_URL: DB_URL,
      PORT: String(API_PORT),
      WEB_ORIGIN,
      SESSION_TTL_SECONDS: '604800'
    }));
    children.push(spawnDetached('pnpm', ['--filter', '@storyforge/web', 'dev'], {
      E2E_WEB_PORT: String(WEB_PORT)
    }));
    await waitFor(apiUrl, 120_000);
    await waitFor(WEB_ORIGIN, 120_000);
  } else {
    log('web 已在运行，复用现有实例');
  }

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ baseURL: WEB_ORIGIN });

  // 3) 打开基准章节：由 BENCH_CHAPTER_URL 提供（先用 med3-decorations.spec.ts 的
  //    seedDecorationsChapter 生成含 500 锚点的章节并取回其 URL）。
  const chapterUrl = process.env.BENCH_CHAPTER_URL;
  if (!chapterUrl) {
    log('未提供 BENCH_CHAPTER_URL。请先运行 med3-decorations.spec.ts 生成基准章节，再传入其 URL 采集性能。');
    await browser.close();
    return;
  }
  // 登录：基准章节受保护，未登录会重定向到登录页导致 .ProseMirror 不出现。
  log('登录…');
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

  log(`打开基准章节 ${chapterUrl}…`);
  await page.goto(chapterUrl);
  await page.locator('.ProseMirror').waitFor({ state: 'visible' });
  await page.waitForTimeout(2_000);

  // 5) 采集装饰构建指标。滚动用 Playwright 侧驱动（page.evaluate 单次设 scrollTop），
  //    等待用 page.waitForTimeout——headless 下页面内 requestAnimationFrame 会被节流/暂停，
  //    不能在页面 evaluate 内 await rAF（会永久卡住）。
  log('采集性能指标…');
  // 滚动容器与装饰选择器由页面环境提供。
  const env = await page.evaluate(() => {
    const scroller = document.querySelector('.workbench-center');
    if (!scroller) throw new Error('未找到滚动容器 .workbench-center');
    const editor = document.querySelector('.ProseMirror');
    if (!editor) throw new Error('未找到编辑器');
    return { maxScroll: Math.max(1, scroller.scrollHeight - scroller.clientHeight) };
  });
  const metrics = { buildTimes: [], fpsSamples: [], widgetCounts: [] };
  // 逐样本滚动采样：设 scrollTop 后轮询直到 widget 计数连续两帧稳定，
  // 计「滚动事件 → 装饰重建完成」的往返耗时（含视口插件 rAF 合并与 DOM 更新）。
  const readWidgetCount = () => page.evaluate(() => document.querySelectorAll('[data-role-mark]').length);
  for (let i = 0; i < SAMPLES; i += 1) {
    const t0 = Date.now();
    const target = (i % 4) * Math.floor(env.maxScroll / 4);
    await page.evaluate((scrollTop) => {
      const scroller = document.querySelector('.workbench-center');
      if (!scroller) return;
      scroller.scrollTop = scrollTop;
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
    }, target);
    let previous = -1;
    let stableFrames = 0;
    while (stableFrames < 2 && Date.now() - t0 < 2_000) {
      const current = await readWidgetCount();
      stableFrames = current === previous ? stableFrames + 1 : 0;
      previous = current;
      await page.waitForTimeout(16);
    }
    const buildMs = Date.now() - t0;
    if (i === 0 || i === 10 || i === 20 || i === 29) {
      log(`采样 ${i + 1}/${SAMPLES}，单次 ${buildMs}ms`);
    }
    metrics.buildTimes.push(buildMs);
    metrics.widgetCounts.push(await readWidgetCount());
  }
  // 真实 FPS：页面内连续 20 帧的 requestAnimationFrame 间隔取倒数。
  // 帧数不足（后台页面被节流）时以空结果兜底，避免永久挂起。
  const frameDeltas = await page.evaluate(
    () =>
      new Promise((resolveFrames) => {
        const deltas = [];
        let last = performance.now();
        let settled = false;
        const finish = () => {
          if (!settled) {
            settled = true;
            resolveFrames(deltas);
          }
        };
        const tick = (now) => {
          deltas.push(now - last);
          last = now;
          if (deltas.length < 20) requestAnimationFrame(tick);
          else finish();
        };
        requestAnimationFrame(tick);
        setTimeout(finish, 3_000);
      })
  );
  metrics.fpsSamples = frameDeltas.map((delta) => (delta > 0 ? 1000 / delta : 0));

  // 6) 汇总输出
  const sortedBuild = [...metrics.buildTimes].sort((a, b) => a - b);
  const sortedFps = [...metrics.fpsSamples].sort((a, b) => a - b);
  const summary = {
    generatedAt: new Date().toISOString(),
    scenario: { paragraphs: PARAGRAPH_COUNT, anchors: ANCHOR_COUNT, samples: SAMPLES },
    decorationBuildMs: {
      p50: Number(percentile(sortedBuild, 50).toFixed(2)),
      p95: Number(percentile(sortedBuild, 95).toFixed(2)),
      max: Number(Math.max(...sortedBuild).toFixed(2))
    },
    scrollFps: {
      p50: Number(percentile(sortedFps, 50).toFixed(1)),
      p95: Number(percentile(sortedFps, 95).toFixed(1)),
      min: Number(Math.min(...sortedFps).toFixed(1))
    },
    widgetCountMax: Math.max(...metrics.widgetCounts),
    widgetCountMin: Math.min(...metrics.widgetCounts)
  };

  const outDir = resolve(root, 'test-results');
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
  const outFile = resolve(outDir, 'bench-editor-decorations.json');
  writeFileSync(outFile, `${JSON.stringify(summary, null, 2)}\n`);
  log(`基准结果已写入 ${outFile}`);
  log(JSON.stringify(summary, null, 2));

  await browser.close();
  for (const child of children) child.kill();
}

main().catch((error) => {
  process.stderr.write(`[bench] 失败: ${error.stack ?? error}\n`);
  process.exitCode = 1;
});
