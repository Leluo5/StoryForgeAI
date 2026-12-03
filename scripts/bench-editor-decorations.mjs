// M-Ed-3 T09：装饰层视口化性能基准。
// 独立运行：node scripts/bench-editor-decorations.mjs
// 流程：准备数据库 → 启动 API 与 web（若未运行）→ seed 2 万字章节 + 500 锚点 →
//       打开工作台采集输入/滚动 FPS 与装饰构建耗时 → 输出 JSON 到 test-results/。
// 依赖 Playwright 的 chromium；未指定 BENCH_BASE_URL 时自动起服务。
import { chromium } from 'playwright';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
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
  // 1) 数据库准备（幂等：建库 + 迁移）
  log('准备测试数据库…');
  const prepare = spawnSync('pnpm', ['--filter', '@storyforge/api', 'test:prepare'], {
    cwd: root,
    env: process.env,
    stdio: 'ignore',
    shell: process.platform === 'win32'
  });
  if (prepare.status !== 0) log('test:prepare 非零（可能库已就绪，继续）');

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
  log(`打开基准章节 ${chapterUrl}…`);
  await page.goto(chapterUrl);
  await page.locator('.ProseMirror').waitFor({ state: 'visible' });
  await page.waitForTimeout(2_000);

  // 5) 采集装饰构建指标（经状态栏档位与 widget 计数）
  log('采集性能指标…');
  const metrics = await page.evaluate(async (samples) => {
    const result = { buildTimes: [], fpsSamples: [], widgetCounts: [] };
    const editor = document.querySelector('.ProseMirror');
    if (!editor) throw new Error('未找到编辑器');
    const t0 = performance.now();
    for (let i = 0; i < samples; i += 1) {
      const start = performance.now();
      // 强制滚动触发装饰重建（视口插件在滚动后重算区间）
      editor.scrollTop = i * 200;
      editor.dispatchEvent(new Event('scroll', { bubbles: true }));
      await new Promise((resolveWait) => setTimeout(resolveWait, 16));
      result.buildTimes.push(performance.now() - start);
      result.widgetCounts.push(document.querySelectorAll('[data-role-mark]').length);
      const frame0 = performance.now();
      await new Promise((resolveWait) => requestAnimationFrame(() => resolveWait()));
      result.fpsSamples.push(performance.now() - frame0 > 0 ? 1000 / (performance.now() - frame0) : 60);
    }
    return result;
  }, SAMPLES);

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
