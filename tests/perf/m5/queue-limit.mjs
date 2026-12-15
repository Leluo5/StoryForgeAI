// M5 T04 / PF-04：队列上限与排队可查询。
// 方法：以 AI_TASK_QUEUE_CONCURRENCY=1 启动独立 API 实例（端口 3004），连续创建 9 个任务，
// 轮询任务列表记录同时 running 的最大值与排队的最大数量，验证「并发受控 + 第 9 个可查询」。
// 默认并发 8 由 apps/api/src/ai/ai-task.queue-concurrency.test.ts 与代码常量共同证明。
import {
  apiEnv,
  ensureChapter,
  ensureWork,
  jsonOf,
  login,
  log,
  saveResult,
  spawnService,
  stopChildren,
  waitFor
} from './lib.mjs';
import { THRESHOLDS } from './thresholds.mjs';

const PORT = Number(process.env.M5_QUEUE_PORT ?? 3004);
const BASE = `http://127.0.0.1:${PORT}/api/v1`;
const TASKS = Number(process.env.M5_QUEUE_TASKS ?? 9);

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function snapshot(client, workId, chapterId) {
  const list = await jsonOf(
    await client.request(`/works/${workId}/chapters/${chapterId}/ai-tasks?page_size=100`, {})
  );
  return list.tasks ?? [];
}

async function main() {
  let api = null;
  try {
    api = spawnService('pnpm', ['--filter', '@storyforge/api', 'start'], apiEnv({
      PORT: String(PORT),
      AI_TASK_QUEUE_CONCURRENCY: '1'
    }));
    await waitFor(`${BASE}/health`, 180_000);
    const client = await login(BASE);
    const work = await ensureWork(client, 'M5 队列基线作品');
    const { chapter } = await ensureChapter(client, work.id);

    const created = [];
    for (let i = 1; i <= TASKS; i += 1) {
      const result = await jsonOf(
        await client.request(`/works/${work.id}/chapters/${chapter.id}/ai-tasks`, {
          method: 'POST',
          body: { tool: 'polish', input_summary: { m5_queue: i }, idempotency_key: `m5-queue-${Date.now()}-${i}` }
        })
      );
      created.push({ index: i, id: result.task.id, statusAtCreate: result.task.status });
    }

    let maxRunning = 0;
    let maxQueued = 0;
    const observedStatuses = new Set();
    const deadline = Date.now() + 90_000;
    let terminal = false;
    while (Date.now() < deadline) {
      const tasks = await snapshot(client, work.id, chapter.id);
      const running = tasks.filter((task) => task.status === 'running').length;
      const queued = tasks.filter((task) => task.status === 'queued').length;
      maxRunning = Math.max(maxRunning, running);
      maxQueued = Math.max(maxQueued, queued);
      for (const task of tasks) observedStatuses.add(task.status);
      const pending = tasks.filter((task) => task.status === 'queued' || task.status === 'running').length;
      if (pending === 0 && tasks.length >= TASKS) {
        terminal = true;
        break;
      }
      await sleep(25);
    }

    const finalTasks = await snapshot(client, work.id, chapter.id);
    const succeeded = finalTasks.filter((task) => task.status === 'succeeded').length;
    const report = {
      generatedAt: new Date().toISOString(),
      scenario: { concurrencyEnv: 1, tasks: TASKS, defaultConcurrency: THRESHOLDS.queue.maxConcurrent },
      created,
      maxRunningObserved: maxRunning,
      maxQueuedObserved: maxQueued,
      observedStatuses: [...observedStatuses],
      terminal,
      succeeded,
      pass:
        created.every((task) => task.statusAtCreate === 'queued') &&
        maxRunning <= 1 &&
        maxQueued >= 1 &&
        terminal
    };
    saveResult('queue-limit', report);
    log(
      `队列：创建 ${created.length} 个均为 queued，观察最大 running=${maxRunning}、最大 queued=${maxQueued}，` +
        `最终成功 ${succeeded}，pass=${report.pass}`
    );
    if (!report.pass) process.exitCode = 1;
  } finally {
    stopChildren([api]);
  }
}

main().catch((error) => {
  process.stderr.write(`[m5] queue-limit 失败：${error.stack ?? error}\n`);
  process.exitCode = 1;
});
