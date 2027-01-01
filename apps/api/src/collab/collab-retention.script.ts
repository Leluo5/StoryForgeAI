import 'reflect-metadata';
import 'dotenv/config';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLogEntity } from '../database/audit-log.entity';
import { NotificationEntity } from '../database/notification.entity';
import { VersionSnapshotEntity } from '../database/version-snapshot.entity';
import { env } from '../config/env';
import { AuditService } from '../revision/audit.service';
import { CollabRetentionService } from './collab-retention.service';

// 07 协作与治理批次 4（T4.1）· 协作保留期清理脚本入口
// 用法：pnpm --filter @storyforge/api cleanup:collab
// 只出脚本，不内置定时；部署者用 cron 包裹（如每日 03:30 执行一次）。
// 幂等：重复执行安全（已删空时删除 0 行即退出；无可删行时不写审计）。
// 输出一行 JSON：{ ok, audit_deleted, notifications_deleted, snapshots_deleted, total_deleted, skipped }

@Module({
  imports: [
    TypeOrmModule.forRoot({
      type: 'postgres',
      url: env.DATABASE_URL,
      entities: [AuditLogEntity, NotificationEntity, VersionSnapshotEntity],
      synchronize: false,
      logging: false
    })
  ],
  providers: [CollabRetentionService, AuditService]
})
class CollabRetentionScriptModule {}

async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(CollabRetentionScriptModule, { logger: ['error', 'warn'] });
  const result = await app.get(CollabRetentionService).run();
  // eslint-disable-next-line no-console -- 脚本唯一输出，供 cron / 运维日志采集
  console.log(JSON.stringify({ ok: true, ...result }));
  await app.close();
}

main().catch((error) => {
  // eslint-disable-next-line no-console -- 失败以非零退出码 + 单行 JSON 报告
  console.error(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
});
