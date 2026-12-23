// T1.4 运维脚本重置密码（D-2=A）：重置已有账号 → 旧会话吊销 → 写审计 → 新密码可登录
// 依赖真实 PostgreSQL（与 writing-fixture 同库，串行执行）。
import { randomUUID } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { createDataSource } from '../database/data-source';
import { AuditLogEntity } from '../database/audit-log.entity';
import { AuthorEntity } from '../database/author.entity';
import { NotificationEntity } from '../database/notification.entity';
import { SessionEntity } from '../database/session.entity';
import { testDatabaseUrl } from '../../test/test-database';
import { AuthService } from './auth.service';
import { PasswordService } from './password.service';
import { resetAuthorPassword } from './reset-password';

const EMAIL = 'reset-target@example.com';
const ORIGINAL_PASSWORD = 'original-password';
const NEW_PASSWORD = 'reset-password-2026';

let dataSource: DataSource;
let passwordService: PasswordService;
let auth: AuthService;

beforeAll(async () => {
  dataSource = createDataSource(testDatabaseUrl());
  if (!dataSource.isInitialized) await dataSource.initialize();
  await dataSource.runMigrations();
  passwordService = new PasswordService();
  auth = new AuthService(
    dataSource.getRepository(AuthorEntity),
    dataSource.getRepository(SessionEntity),
    passwordService,
    dataSource.getRepository(NotificationEntity),
    dataSource
  );
});

afterAll(async () => {
  // 共享测试库由下一个文件的 fixture TRUNCATE 清理；这里只关连接
  if (dataSource.isInitialized) await dataSource.destroy();
});

async function seedAuthor(): Promise<{ id: string; sessionRaw: string }> {
  await dataSource.query('TRUNCATE TABLE audit_logs, sessions, authors RESTART IDENTITY CASCADE');
  const authors = dataSource.getRepository(AuthorEntity);
  const author = await authors.save(authors.create({
    id: randomUUID(),
    email: EMAIL,
    display_name: 'Reset Target',
    password_hash: await passwordService.hash(ORIGINAL_PASSWORD)
  }));
  const login = await auth.login(EMAIL, ORIGINAL_PASSWORD);
  return { id: author.id, sessionRaw: login.sessionToken };
}

describe('resetAuthorPassword（D-2=A 运维脚本）', () => {
  it('重置后新密码可登录、旧密码失效', async () => {
    await seedAuthor();

    const result = await resetAuthorPassword({ email: EMAIL, password: NEW_PASSWORD }, { dataSource });

    expect(result.email).toBe(EMAIL);
    expect(result.authorId).toBeTruthy();
    await expect(auth.login(EMAIL, NEW_PASSWORD)).resolves.toMatchObject({ author: { email: EMAIL } });
    await expect(auth.login(EMAIL, ORIGINAL_PASSWORD)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('吊销该作者全部未注销会话，并把结果写进审计', async () => {
    const { id, sessionRaw } = await seedAuthor();
    // 旧会话此刻有效
    await expect(auth.validate(sessionRaw)).resolves.toMatchObject({ id });

    const result = await resetAuthorPassword({ email: EMAIL, password: NEW_PASSWORD }, { dataSource });
    expect(result.revokedSessions).toBe(1);
    await expect(auth.validate(sessionRaw)).resolves.toBeNull();

    const audit = await dataSource.getRepository(AuditLogEntity).findOneByOrFail({ id: result.auditId });
    expect(audit).toMatchObject({
      actor_id: null,
      action: 'author_password_reset',
      target_type: 'author',
      target_id: id
    });
    expect(audit.detail).toMatchObject({ source: 'reset-password-script', revoked_sessions: 1, email: EMAIL });
    // 审计不落明文密码
    expect(JSON.stringify(audit.detail)).not.toContain(NEW_PASSWORD);
  });

  it('账号不存在时报错且不创建新账号（创建只能走 bootstrap-author）', async () => {
    await seedAuthor();
    await expect(
      resetAuthorPassword({ email: 'missing@example.com', password: NEW_PASSWORD }, { dataSource })
    ).rejects.toThrow(/账号不存在/);
    const rows = await dataSource.getRepository(AuthorEntity).find();
    expect(rows.map((row) => row.email)).toEqual([EMAIL]);
  });

  it('可重复执行且只更新密码，保留 display_name', async () => {
    await seedAuthor();
    await resetAuthorPassword({ email: EMAIL.toUpperCase(), password: NEW_PASSWORD }, { dataSource });
    const again = await resetAuthorPassword({ email: EMAIL, password: 'third-password-2026' }, { dataSource });

    const rows = await dataSource.getRepository(AuthorEntity).find();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.display_name).toBe('Reset Target');
    await expect(passwordService.verify(rows[0]!.password_hash, 'third-password-2026')).resolves.toBe(true);
    expect(again.revokedSessions).toBe(0);
  });

  it('密码短于 8 位直接拒绝，不改库、不写审计', async () => {
    await seedAuthor();
    await expect(
      resetAuthorPassword({ email: EMAIL, password: 'short' }, { dataSource })
    ).rejects.toBeDefined();
    const audits = await dataSource.getRepository(AuditLogEntity).find();
    expect(audits).toHaveLength(0);
    await expect(auth.login(EMAIL, ORIGINAL_PASSWORD)).resolves.toBeDefined();
  });
});
