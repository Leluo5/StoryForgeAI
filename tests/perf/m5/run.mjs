// M5 T01：一键性能采样编排。
// 流程：准备测试库 → 启动 API/web → seed 千章数据集 → 接口/SSE 采样 → Playwright 编辑器与千章采样
//       → 停止主服务 → 队列上限采样（独立并发=1 实例）→ 汇总 summary.md。
// 用法：pnpm perf:m5（M5_SKIP_PREPARE=1 可复用现有库，M5_SKIP_PLAYWRIGHT=1 跳过浏览器采样）
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import {
  AUTHOR,
  DATABASE_URL,
  REDIS_URL,
  ROOT,
  WEB_ORIGIN,
  API_BASE,
  apiEnv,
  ensureApi,
  ensureWeb,
  login,
  log,
  prepareDatabase,
  stopChildren,
  waitForDown
} from './lib.mjs';
import { seedThousandChapters } from './seed-thousand.mjs';

function runNode(script, env = {}) {
  const status = spawnSync(process.execPath, [resolve(ROOT, 'tests/perf/m5', script)], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, ...apiEnv(env) }
  });
  if (status.status !== 0) {
    log(`${script} 退出码 ${status.status}`);
    return false;
  }
  return true;
}

function runPlaywright() {
  if (process.env.M5_SKIP_PLAYWRIGHT === '1') {
    log('跳过浏览器采样（M5_SKIP_PLAYWRIGHT=1）');
    return true;
  }
  const status = spawnSync(
    'pnpm',
    ['--config.engine-strict=false', 'exec', 'playwright', 'test', '--config', 'tests/perf/m5/playwright.config.ts'],
    {
      cwd: ROOT,
      stdio: 'inherit',
      env: {
        ...process.env,
        ...apiEnv(),
        TEST_DATABASE_URL: DATABASE_URL,
        REDIS_URL,
        AUTHOR_EMAIL: AUTHOR.email,
        AUTHOR_DISPLAY_NAME: AUTHOR.displayName,
        AUTHOR_PASSWORD: AUTHOR.password,
        M5_WEB_ORIGIN: WEB_ORIGIN
      }
    }
  );
  if (status.status !== 0) log(`Playwright 性能采样退出码 ${status.status}`);
  return status.status === 0;
}

async function main() {
  const children = [];
  const results = {};
  try {
    await prepareDatabase();
    children.push(await ensureApi());
    children.push(await ensureWeb());

    const seed = await seedThousandChapters(await login());
    results.seed = seed.chapters > 0;

    results.apiLoad = runNode('api-load.mjs');
    results.sse = runNode('sse-first-byte.mjs');
    results.browser = runPlaywright();
  } finally {
    stopChildren(children);
  }

  // 等主实例完全退出后再跑「并发=1」的队列采样，否则 8 并发的残留 worker 会污染观测
  const apiDown = await waitForDown(`${API_BASE}/health`);
  const webDown = await waitForDown(WEB_ORIGIN);
  if (!apiDown || !webDown) log(`警告：端口未完全释放（api=${apiDown}, web=${webDown}）`);
  results.queue = runNode('queue-limit.mjs');
  results.report = runNode('report.mjs');

  log(`采样完成：${JSON.stringify(results)}`);
  if (Object.values(results).includes(false)) process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`[m5] run 失败：${error.stack ?? error}\n`);
  process.exitCode = 1;
});
