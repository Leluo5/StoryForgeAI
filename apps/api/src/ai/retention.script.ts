import 'reflect-metadata';
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AiTaskEntity } from '../database/ai-task.entity';
import { AiTaskEventEntity } from '../database/ai-task-event.entity';
import { AiTaskRetentionService } from './ai-task-retention.service';
import { env } from '../config/env';

// 06 域批次 5（T5.3）· AI 任务保留清理脚本入口
// 用法：pnpm --filter @storyforge/api exec ts-node src/ai/retention.script.ts
// 只出脚本，不内置定时；部署者用 cron 包裹（如每日 03:00 执行一次）。
// 幂等：重复执行安全（已删空时删除 0 行即退出）。

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'postgres',
      url: env.DATABASE_URL,
      entities: [AiTaskEntity, AiTaskEventEntity],
      synchronize: false,
      logging: false
    }),
    TypeOrmModule.forFeature([AiTaskEntity, AiTaskEventEntity])
  ],
  providers: [AiTaskRetentionService]
})
class RetentionScriptModule {}

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(RetentionScriptModule, { logger: ['error', 'warn'] });
  const service = app.get(AiTaskRetentionService);
  const result = await service.run();
  // eslint-disable-next-line no-console
  console.log(JSON.stringify({ ok: true, ...result }));
  await app.close();
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
});
