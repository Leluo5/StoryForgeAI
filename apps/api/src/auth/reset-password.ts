// 账号与安全批次 1 · T1.4（D-2=A 运维脚本重置密码）
//
// 口径：
// - 只重置「已存在」的账号，不创建新账号（创建走 bootstrap-author）；
// - 密钥写入复用 bootstrap-author 的 `orUpdate` 语义（按 email 命中，只更新 password_hash），
//   因此脚本可重复执行、不与并发引导互相覆盖 display_name；
// - 同一事务内：更新 password_hash → 吊销该作者全部未过期会话 → 写 audit_logs
//   （action=author_password_reset），保证「重置后旧会话立即失效」且可追溯；
// - 用法：AUTHOR_EMAIL=... AUTHOR_PASSWORD=... pnpm --filter @storyforge/api reset:password
//   生产口径见 docs/07-上线与运维/环境与依赖部署手册.md §4.4。
import '../config/env';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { DataSource } from 'typeorm';
import { createDataSource } from '../database/data-source';
import { AuditLogEntity } from '../database/audit-log.entity';
import { AuthorEntity } from '../database/author.entity';
import { SessionEntity } from '../database/session.entity';
import { PasswordService } from './password.service';

const resetEnvSchema = z.object({
  AUTHOR_EMAIL: z.string().trim().email().max(320).transform((email) => email.toLowerCase()),
  AUTHOR_PASSWORD: z.string().min(8).max(128)
});

/** 函数入参校验（与脚本环境变量同强度：邮箱规范化 + 密码 8–128） */
const resetInputSchema = z.object({
  email: z.string().trim().email().max(320).transform((email) => email.toLowerCase()),
  password: z.string().min(8).max(128)
});

export interface ResetPasswordInput {
  email: string;
  password: string;
}

export interface ResetPasswordResult {
  authorId: string;
  email: string;
  /** 本次吊销的未注销会话数（0 表示重置时作者没有活动会话） */
  revokedSessions: number;
  /** 审计行 id（audit_logs.id），供运维回执引用 */
  auditId: string;
}

/**
 * 重置已有作者密码（运维脚本核心；导出供测试直接调用）。
 * @param options.dataSource 复用外部连接（测试注入）；不传则自建并在结束后关闭
 */
export async function resetAuthorPassword(
  input: ResetPasswordInput,
  options: { dataSource?: DataSource; passwordService?: PasswordService } = {}
): Promise<ResetPasswordResult> {
  const parsed = resetInputSchema.parse(input);
  const passwordService = options.passwordService ?? new PasswordService();
  const ownsDataSource = !options.dataSource;
  const dataSource = options.dataSource ?? createDataSource();

  if (ownsDataSource && !dataSource.isInitialized) await dataSource.initialize();
  try {
    const passwordHash = await passwordService.hash(parsed.password);
    return await dataSource.transaction(async (manager) => {
      const authors = manager.getRepository(AuthorEntity);
      const existing = await authors.findOne({ where: { email: parsed.email } });
      if (!existing) {
        // 不静默创建账号：脚本只做「重置」，创建账号必须显式走 bootstrap-author
        throw new Error(`账号不存在：${parsed.email}（请先执行 bootstrap:author 创建账号）`);
      }

      await authors.createQueryBuilder()
        .insert()
        .values({
          email: parsed.email,
          display_name: existing.display_name,
          password_hash: passwordHash
        })
        // 与 bootstrap-author 同口径：按 email 命中只覆盖 password_hash
        .orUpdate(['password_hash'], ['email'])
        .execute();

      const revoked = await manager.getRepository(SessionEntity)
        .createQueryBuilder()
        .update()
        .set({ revoked_at: new Date() })
        .where('author_id = :authorId', { authorId: existing.id })
        .andWhere('revoked_at IS NULL')
        .execute();

      const audit = manager.getRepository(AuditLogEntity).create({
        id: randomUUID(),
        actor_id: null,
        action: 'author_password_reset',
        target_type: 'author',
        target_id: existing.id,
        detail: {
          source: 'reset-password-script',
          revoked_sessions: revoked.affected ?? 0,
          email: parsed.email
        }
      });
      const savedAudit = await manager.getRepository(AuditLogEntity).save(audit);

      return {
        authorId: existing.id,
        email: parsed.email,
        revokedSessions: revoked.affected ?? 0,
        auditId: savedAudit.id
      };
    });
  } finally {
    if (ownsDataSource && dataSource.isInitialized) await dataSource.destroy();
  }
}

if (require.main === module) {
  void (async () => {
    const input = resetEnvSchema.parse(process.env);
    const result = await resetAuthorPassword({ email: input.AUTHOR_EMAIL, password: input.AUTHOR_PASSWORD });
    console.info(
      `password reset complete: ${result.email} (author ${result.authorId}, revoked sessions ${result.revokedSessions}, audit ${result.auditId})`
    );
  })().catch((error: unknown) => {
    console.error(`password reset failed: ${(error as Error)?.message ?? String(error)}`);
    process.exitCode = 1;
  });
}
