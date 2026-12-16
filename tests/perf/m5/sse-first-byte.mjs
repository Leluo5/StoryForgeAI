// M5 T04 / PF-02：SSE 首包采样。发起 Mock AI 任务后订阅事件流，记录首个事件到达时间。
// 独立运行：node tests/perf/m5/sse-first-byte.mjs
// 口径：P95 <500ms、P99 <1s，30 次采样；不含模型排队时间（服务端 mock 即时产出）。
import { randomUUID } from 'node:crypto';
import {
  API_BASE,
  ensureApi,
  ensureChapter,
  ensureWork,
  hardware,
  isUp,
  jsonOf,
  login,
  log,
  saveResult,
  stopChildren,
  waitFor
} from './lib.mjs';
import { THRESHOLDS, evaluate } from './thresholds.mjs';

const SAMPLES = Number(process.env.M5_SSE_SAMPLES ?? THRESHOLDS.sse.samples);
const TIMEOUT_MS = Number(process.env.M5_SSE_TIMEOUT_MS ?? 10_000);

async function firstByte(client, workId, chapterId, index) {
  const created = await jsonOf(
    await client.request(`/works/${workId}/chapters/${chapterId}/ai-tasks`, {
      method: 'POST',
      body: { tool: 'polish', input_summary: { m5_sample: index }, idempotency_key: `m5-sse-${randomUUID()}` }
    })
  );
  const taskId = created.task.id;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const started = performance.now();
  try {
    const response = await fetch(`${API_BASE}/works/${workId}/ai-tasks/${taskId}/events`, {
      headers: { cookie: client.cookie, accept: 'text/event-stream' },
      signal: controller.signal
    });
    if (!response.ok || !response.body) throw new Error(`SSE HTTP ${response.status}`);
    const reader = response.body.getReader();
    let buffer = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += new TextDecoder().decode(value);
      if (buffer.includes('\n\n') || buffer.trimStart().startsWith('data:')) {
        return performance.now() - started;
      }
    }
    throw new Error('SSE 流在首个事件前结束');
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function main() {
  let api = null;
  try {
    if (!(await isUp(`${API_BASE}/health`))) api = await ensureApi();
    await waitFor(`${API_BASE}/health`, 120_000);
    const client = await login();
    const work = await ensureWork(client, 'M5 SSE 基线作品');
    const { chapter } = await ensureChapter(client, work.id);
    log(`SSE 采样目标：作品 ${work.id} / 章节 ${chapter.id}`);

    // 预热一次，避免首个任务承担连接建立与模块懒加载开销（冷/热分开记录，报告只计热启动）
    const cold = await firstByte(client, work.id, chapter.id, 0);
    const samples = [];
    for (let i = 1; i <= SAMPLES; i += 1) {
      samples.push(await firstByte(client, work.id, chapter.id, i));
    }
    const summary = evaluate(samples, THRESHOLDS.sse);
    const report = {
      generatedAt: new Date().toISOString(),
      scenario: { samples: SAMPLES, timeoutMs: TIMEOUT_MS },
      hardware: hardware(),
      thresholds: THRESHOLDS.sse,
      coldStartMs: Number(cold.toFixed(2)),
      samples: samples.map((value) => Number(value.toFixed(2))),
      ...summary,
      pass: summary.pass
    };
    saveResult('sse-first-byte', report);
    log(`SSE 首包：P95 ${summary.p95}ms / P99 ${summary.p99}ms（冷启动 ${report.coldStartMs}ms），pass=${report.pass}`);
    if (!report.pass) process.exitCode = 1;
  } finally {
    stopChildren([api]);
  }
}

main().catch((error) => {
  process.stderr.write(`[m5] sse-first-byte 失败：${error.stack ?? error}\n`);
  process.exitCode = 1;
});
