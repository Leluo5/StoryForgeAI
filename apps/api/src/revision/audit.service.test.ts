import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { AuditLogEntity } from '../database/audit-log.entity';
import { AuditService } from './audit.service';

let fixture: WritingFixture;
let service: AuditService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  service = new AuditService(fixture.dataSource);
});
afterEach(() => destroyWritingFixture(fixture));

describe('AuditService', () => {
  it('records an audit log and embeds work_id into detail', async () => {
    const log = await service.record(fixture.authorId, 'revision_create', 'revision_set', randomUUID(), {
      chapter_id: fixture.chapterId,
      base_version: 0
    }, fixture.workId);
    expect(log.action).toBe('revision_create');
    // T1.2：双写——work_id 列供索引查询，detail.work_id 保留兼容旧读路径
    expect(log.work_id).toBe(fixture.workId);
    expect(log.detail.work_id).toBe(fixture.workId);
  });

  it('backfills legacy detail-only rows and keeps column/jsonb queries consistent', async () => {
    const legacyId = randomUUID();
    const repository = fixture.dataSource.getRepository(AuditLogEntity);
    // 模拟迁移前的存量行：只有 detail.work_id，列为 NULL
    await repository.query(
      `INSERT INTO audit_logs (id, actor_id, action, target_type, target_id, detail)
       VALUES ($1, $2, 'legacy_action', 'todo', NULL, $3::jsonb)`,
      [legacyId, fixture.authorId, JSON.stringify({ work_id: fixture.workId })]
    );
    expect((await repository.findOneByOrFail({ id: legacyId })).work_id).toBeNull();

    // 迁移内的回填语句（幂等）：标准 UUID 才解析，非法/缺失保持 NULL
    await repository.query(`
      UPDATE audit_logs
         SET work_id = (detail->>'work_id')::uuid
       WHERE work_id IS NULL
         AND detail ? 'work_id'
         AND detail->>'work_id' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    `);
    expect((await repository.findOneByOrFail({ id: legacyId })).work_id).toBe(fixture.workId);

    // 列过滤与 jsonb 过滤结果一致（G-2）
    const byColumn = await service.query(fixture.authorId, fixture.workId, { action: 'legacy_action' });
    const rows = await repository.query<{ count: number }[]>(
      `SELECT count(*)::int AS count FROM audit_logs WHERE action = 'legacy_action' AND detail->>'work_id' = $1`,
      [fixture.workId]
    );
    expect(byColumn.total).toBe(1);
    expect(byColumn.total).toBe(rows[0]!.count);
  });

  it('queries audit logs within a work scope only', async () => {
    await service.record(fixture.authorId, 'todo_status', 'todo', randomUUID(), { from: 'open', to: 'done' }, fixture.workId);
    await service.record(fixture.authorId, 'comment_resolve', 'comment_thread', randomUUID(), {}, fixture.workId);
    // 另一作品的审计不应被查到
    await service.record(fixture.authorId, 'version_rollback', 'revision_set', randomUUID(), {}, randomUUID());
    const result = await service.query(fixture.authorId, fixture.workId, {});
    expect(result.total).toBe(2);
    expect(result.audit_logs.every((l) => l.detail.work_id === fixture.workId)).toBe(true);
  });

  it('filters by actor / action / target_type', async () => {
    await service.record(fixture.authorId, 'revision_accept', 'revision_set', randomUUID(), {}, fixture.workId);
    await service.record(fixture.authorId, 'revision_reject', 'revision_set', randomUUID(), {}, fixture.workId);
    await service.record(fixture.otherAuthorId, 'revision_accept', 'revision_set', randomUUID(), {}, fixture.workId);
    const byAction = await service.query(fixture.authorId, fixture.workId, { action: 'revision_accept' });
    expect(byAction.total).toBe(2);
    const byActor = await service.query(fixture.authorId, fixture.workId, { actor_id: fixture.authorId });
    expect(byActor.total).toBe(2);
    const byType = await service.query(fixture.authorId, fixture.workId, { target_type: 'revision_set' });
    expect(byType.total).toBe(3);
  });

  it('filters by time range', async () => {
    await service.record(fixture.authorId, 'revision_create', 'revision_set', randomUUID(), {}, fixture.workId);
    const future = new Date(Date.now() + 60_000).toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();
    const within = await service.query(fixture.authorId, fixture.workId, { from: past, to: future });
    expect(within.total).toBe(1);
    const afterFuture = await service.query(fixture.authorId, fixture.workId, { from: future });
    expect(afterFuture.total).toBe(0);
  });

  it('paginates audit logs', async () => {
    for (let i = 0; i < 5; i++) {
      await service.record(fixture.authorId, `action_${i}`, 'todo', randomUUID(), {}, fixture.workId);
    }
    const page = await service.query(fixture.authorId, fixture.workId, { page: 1, page_size: 3 });
    expect(page.audit_logs).toHaveLength(3);
    expect(page.total).toBe(5);
    expect(page.page_size).toBe(3);
  });

  it('returns empty for a work with no audit logs', async () => {
    const result = await service.query(fixture.authorId, fixture.workId, {});
    expect(result.total).toBe(0);
    expect(result.audit_logs).toEqual([]);
  });

  it('never exposes another work audit log through cross-work query', async () => {
    await service.record(fixture.authorId, 'version_rollback', 'revision_set', randomUUID(), {}, fixture.workId);
    await service.record(fixture.authorId, 'version_rollback', 'revision_set', randomUUID(), {}, randomUUID());
    // 查询不存在的作品：与越权同口径，一律 404
    await expect(service.query(fixture.authorId, randomUUID(), {}))
      .rejects.toMatchObject({ status: 404 });
  });

  it('rejects another author reading this work audit with 404 without leaking existence', async () => {
    await service.record(fixture.authorId, 'revision_create', 'revision_set', randomUUID(), {}, fixture.workId);
    await expect(service.query(fixture.otherAuthorId, fixture.workId, {}))
      .rejects.toMatchObject({ status: 404 });
    await expect(service.query(fixture.otherAuthorId, fixture.workId, { action: 'revision_create' }))
      .rejects.toMatchObject({ status: 404 });
    // 归属校验不影响作者本人的正常查询
    const own = await service.query(fixture.authorId, fixture.workId, { action: 'revision_create' });
    expect(own.total).toBe(1);
  });
});
