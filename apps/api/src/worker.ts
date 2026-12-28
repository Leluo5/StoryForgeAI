import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { writeFile } from 'node:fs/promises';
import { AppModule } from './app.module';
import { assertKnowledgeVectorExtension } from './database/data-source';
import { AiTaskProcessor } from './ai/ai-task.processor';
import { CollabArchiveProcessor } from './collab/collab-archive.processor';
import { KnowledgeJobWorker } from './knowledge/knowledge-job.worker';
import { AgentTaskTurnProcessor } from './agent-task/agent-task-turn.processor';

// M6 T01/T02 · 独立队列消费进程（与 api 同镜像、不同命令：node dist/worker.js）
// 口径：
//   - 只拉 BullMQ 消费者，不开 HTTP 端口；api 侧用 QUEUE_WORKERS_ENABLED=false 关闭内联消费；
//   - 启动前同样校验 pgvector 扩展，避免消费进程静默降级；
//   - 迁移由独立 job 先跑完（Compose 依赖），本进程不做迁移；
//   - 心跳文件给 Compose healthcheck 用（无 HTTP 端口时的存活证据），默认 /tmp/storyforge-worker.heartbeat。
const HEARTBEAT_FILE = process.env.WORKER_HEARTBEAT_FILE ?? '/tmp/storyforge-worker.heartbeat';
const HEARTBEAT_INTERVAL_MS = 5_000;

export async function bootstrapWorker(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['log', 'warn', 'error']
  });

  await assertKnowledgeVectorExtension(app.get(DataSource));

  const workers = [
    app.get(AiTaskProcessor).createWorker(),
    app.get(CollabArchiveProcessor).createWorker(),
    app.get(KnowledgeJobWorker).createWorker(),
    app.get(AgentTaskTurnProcessor).createWorker()
  ];

  const heartbeat = (): void => {
    void writeFile(HEARTBEAT_FILE, new Date().toISOString()).catch(() => {
      // 心跳写失败不影响消费；healthcheck 会自行判失败
    });
  };
  heartbeat();
  const timer = setInterval(heartbeat, HEARTBEAT_INTERVAL_MS);

  console.log(`[worker] consumers started: ${workers.map((worker) => worker.name).join(', ')}`);

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[worker] ${signal}: closing consumers`);
    clearInterval(timer);
    await Promise.all(workers.map((worker) => worker.close()));
    await app.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

if (require.main === module) {
  void bootstrapWorker().catch(() => {
    console.error('Worker failed to start');
    process.exitCode = 1;
  });
}
