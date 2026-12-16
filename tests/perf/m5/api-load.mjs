// M5 T04 / PF-01：50 并发混合读/写接口压测。
// 独立运行：node tests/perf/m5/api-load.mjs（自带 API 启动与测试库准备）
// 口径：不含模型网络；冷启动预热 20 次后采样；P95 ≤200ms / P99 ≤500ms，错误率 <0.1%。
import {
  ensureApi,
  ensureChapter,
  ensureWork,
  hardware,
  isUp,
  login,
  log,
  saveResult,
  stopChildren,
  waitFor,
  API_BASE
} from './lib.mjs';
import { THRESHOLDS, evaluate, percentileSummary } from './thresholds.mjs';

const CONCURRENCY = Number(process.env.M5_API_CONCURRENCY ?? THRESHOLDS.api.concurrency);
const ROUNDS = Number(process.env.M5_API_ROUNDS ?? 8);
const WARMUP = Number(process.env.M5_API_WARMUP ?? 20);

async function measure(client, workId, chapterId, index) {
  const kind = index % 4;
  const started = performance.now();
  let response;
  try {
    if (kind === 0) {
      response = await client.request('/works');
    } else if (kind === 1) {
      response = await client.request(`/works/${workId}/tree`);
    } else if (kind === 2) {
      response = await client.request(`/works/${workId}/chapters/${chapterId}`);
    } else {
      response = await client.request(`/works/${workId}/chapters/${chapterId}`, {
        method: 'PATCH',
        body: { title: index % 8 === 3 ? '性能章节甲' : '性能章节乙' }
      });
    }
    const elapsed = performance.now() - started;
    if (response.status >= 500) return { ms: elapsed, status: response.status, kind };
    if (!response.ok) {
      await response.text();
      return { ms: elapsed, status: response.status, kind };
    }
    await response.arrayBuffer();
    return { ms: elapsed, status: response.status, kind };
  } catch (error) {
    return { ms: performance.now() - started, status: 0, kind, error: String(error) };
  }
}

async function main() {
  let api = null;
  try {
    if (!(await isUp(`${API_BASE}/health`))) {
      api = await ensureApi();
    }
    await waitFor(`${API_BASE}/health`, 120_000);
    const client = await login();
    const work = await ensureWork(client, 'M5 性能基线作品');
    const { chapter } = await ensureChapter(client, work.id);
    log(`压测目标：作品 ${work.id} / 章节 ${chapter.id}`);

    for (let i = 0; i < WARMUP; i += 1) await measure(client, work.id, chapter.id, i);

    const startedAt = Date.now();
    const results = [];
    let cursor = 0;
    const total = CONCURRENCY * ROUNDS;
    const runners = Array.from({ length: CONCURRENCY }, async () => {
      while (cursor < total) {
        const index = cursor++;
        results.push(await measure(client, work.id, chapter.id, index));
      }
    });
    await Promise.all(runners);
    const wallMs = Date.now() - startedAt;

    const samples = results.map((result) => result.ms);
    const statuses = results.reduce((acc, result) => {
      const key = String(result.status);
      acc[key] = (acc[key] ?? 0) + 1;
      return acc;
    }, {});
    const failures = results.filter((result) => result.status === 0 || result.status >= 400).length;
    const serverErrors = results.filter((result) => result.status >= 500).length;
    const byKind = [0, 1, 2, 3].map((kind) => {
      const name = ['works', 'tree', 'chapter', 'rename'][kind];
      const subset = results.filter((result) => result.kind === kind).map((result) => result.ms);
      return { endpoint: name, ...percentileSummary(subset) };
    });

    const overall = evaluate(samples, THRESHOLDS.api);
    const errorRate = total === 0 ? 0 : failures / total;
    const report = {
      generatedAt: new Date().toISOString(),
      scenario: { concurrency: CONCURRENCY, rounds: ROUNDS, total, warmup: WARMUP, wallMs },
      hardware: hardware(),
      thresholds: THRESHOLDS.api,
      overall,
      byEndpoint: byKind,
      statuses,
      failures,
      serverErrors,
      errorRate,
      pass: overall.pass && errorRate <= THRESHOLDS.api.errorRateMax && serverErrors === 0
    };
    saveResult('api-load', report);
    log(
      `接口压测：P95 ${overall.p95}ms / P99 ${overall.p99}ms，错误率 ${(errorRate * 100).toFixed(2)}%，` +
        `5xx ${serverErrors}，pass=${report.pass}`
    );
    if (!report.pass) process.exitCode = 1;
  } finally {
    stopChildren([api]);
  }
}

main().catch((error) => {
  process.stderr.write(`[m5] api-load 失败：${error.stack ?? error}\n`);
  process.exitCode = 1;
});
