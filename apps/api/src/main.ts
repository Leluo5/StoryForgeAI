import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { env } from './config/env';
import { assertKnowledgeVectorExtension } from './database/data-source';
import { AiTaskProcessor } from './ai/ai-task.processor';
import { CollabArchiveProcessor } from './collab/collab-archive.processor';
import { KnowledgeJobWorker } from './knowledge/knowledge-job.worker';
import { AgentTaskTurnProcessor } from './agent-task/agent-task-turn.processor';

export async function bootstrap(): Promise<void> {
  // 关闭 Nest 默认 bodyParser（默认 json 100kb），由 configureApp 显式配置更大的 limit。
  // 原因：M-Ed-3 T09 性能基准需 seed「2 万字 + 500 锚点」章节，/changes 全量替换 JSON 超过 100kb，
  // 默认 limit 会抛 PayloadTooLargeError。文件上传走 multer，不受 bodyParser 影响。
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  configureApp(app);

  // M3c-3 知识库 T07：vector 扩展缺失则拒绝启动（向量功能依赖），避免运行时静默降级
  await assertKnowledgeVectorExtension(app.get(DataSource));

  // M6 T01：Compose 拓扑下 api 只提供 HTTP，BullMQ 消费交给独立 worker 容器
  // （QUEUE_WORKERS_ENABLED=false）；本地开发/测试默认 true，链路与既有行为一致。
  const workers = env.QUEUE_WORKERS_ENABLED
    ? [
        // A5/A8：bootstrap 时拉起 AI 任务消费者，任务才能 queued→running→succeeded
        app.get(AiTaskProcessor).createWorker(),
        // F11 归档投递使用独立队列，不拉起消费者 outbox 会停留 pending（F2 §5.5）
        app.get(CollabArchiveProcessor).createWorker(),
        // T27 知识库作业 Worker（M3c-3 F2 §5.3）
        app.get(KnowledgeJobWorker).createWorker(),
        // Agent 任务浮窗轮次 Worker（P1-5）：独立于客户端连接执行
        app.get(AgentTaskTurnProcessor).createWorker()
      ]
    : [];

  await app.listen(env.PORT, env.HOST);

  // 优雅关闭：先停 Worker（不再消费），再关 HTTP，最后收尾
  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[bootstrap] ${signal}: closing workers`);
    await Promise.all(workers.map((worker) => worker.close()));
    await app.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

if (require.main === module) {
  void bootstrap().catch(() => {
    console.error('API failed to start');
    process.exitCode = 1;
  });
}
