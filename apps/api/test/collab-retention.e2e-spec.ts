import { randomUUID } from 'node:crypto';
import type { DataSource } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  CollabRetentionService,
  type CollabRetentionConfig,
  type CollabRetentionTable
} from '../src/collab/collab-retention.service';
import { AuditService } from '../src/revision/audit.service';
import { ROLLBACK_POST_SNAPSHOT_NOTE, ROLLBACK_PRE_SNAPSHOT_NOTE } from '../src/revision/snapshot-notes';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from './writing-fixture';

// 07 协作与治理批次 4（T4.1 / T4.3 / T4.4）· 保留期清理 e2e（真实 PostgreSQL，共享写作夹具）
// 覆盖：空库删 0 且不写审计；审计 / 通知只删过保留期的行且清理前先写 audit_cleanup；幂等重跑删 0；
//       快照六类保护 + 每章窗口；批量上限与单次上限；0 = 关闭；perRunLimit=0 本次不删。

const DAY_MS = 86_400_000;
const DEFAULT_CONFIG: CollabRetentionConfig = {
  auditRetentionDays: 365,
  notificationRetentionDays: 90,
  notificationReadRetentionDays: 30,
  versionSnapshotKeep: 50,
  batchSize: 5000,
  perRunLimit: 100_000
};

let fixture: WritingFixture;
let ds: DataSource;

function daysAgo(days: number): Date {
  return new Date(Date.now() - days * DAY_MS);
}

function buildService(overrides: Partial<CollabRetentionConfig>): CollabRetentionService {
  const config: CollabRetentionConfig = { ...DEFAULT_CONFIG, ...overrides };
  return new CollabRetentionService(ds, new AuditService(ds), () => config);
}

async function insertChapter(version: number, position: number): Promise<string> {
  const id = randomUUID();
  await ds.query(
    `INSERT INTO chapters (id, work_id, volume_id, title, position, document, version, content_hash)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
    [id, fixture.workId, fixture.volumeId, `清理用例章节 ${position}`, position, '{}', version, 'h'.repeat(64)]
  );
  return id;
}

async function insertRevisionSet(chapterId: string, status: string): Promise<string> {
  const id = randomUUID();
  await ds.query(
    `INSERT INTO revision_sets (id, chapter_id, base_version, actor_type, actor_id, operations, status, ai_set)
     VALUES ($1, $2, 0, $3, NULL, $4::jsonb, $5, false)`,
    [id, chapterId, 'author', '[]', status]
  );
  return id;
}

interface SnapshotInput {
  chapterId: string;
  versionNo: number;
  changeType: 'manual' | 'auto';
  note?: string | null;
  revisionSetId?: string | null;
}

async function insertSnapshot(input: SnapshotInput): Promise<string> {
  const id = randomUUID();
  await ds.query(
    `INSERT INTO version_snapshots (id, chapter_id, version_no, document, content_hash, created_by, note, change_type, revision_set_id, created_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10)`,
    [id, input.chapterId, input.versionNo, '{}', 'h'.repeat(64), fixture.authorId, input.note ?? null, input.changeType, input.revisionSetId ?? null, daysAgo(400)]
  );
  return id;
}

async function insertNotification(readAt: Date | null, createdAt: Date): Promise<string> {
  const id = randomUUID();
  await ds.query(
    'INSERT INTO notifications (id, recipient_id, type, linked_object, content, read_at, created_at) VALUES ($1, $2, $3, NULL, $4, $5, $6)',
    [id, fixture.authorId, 'system', '清理用例通知', readAt, createdAt]
  );
  return id;
}

async function insertAudit(action: string, createdAt: Date, detail: Record<string, unknown> = {}, targetType = 'todo'): Promise<string> {
  const id = randomUUID();
  await ds.query(
    'INSERT INTO audit_logs (id, actor_id, action, target_type, target_id, work_id, detail, created_at) VALUES ($1, $2, $3, $4, NULL, $5, $6::jsonb, $7)',
    [id, fixture.authorId, action, targetType, fixture.workId, JSON.stringify(detail), createdAt]
  );
  return id;
}

async function auditRows(): Promise<Array<{ id: string; action: string; actor_id: string | null; detail: Record<string, unknown> }>> {
  return (await ds.query('SELECT id, action, actor_id, detail FROM audit_logs ORDER BY created_at, id')) as Array<{
    id: string;
    action: string;
    actor_id: string | null;
    detail: Record<string, unknown>;
  }>;
}

async function notificationIds(): Promise<string[]> {
  const rows = (await ds.query('SELECT id FROM notifications ORDER BY id')) as Array<{ id: string }>;
  return rows.map((row) => row.id);
}

async function snapshotIds(): Promise<string[]> {
  const rows = (await ds.query('SELECT id FROM version_snapshots ORDER BY id')) as Array<{ id: string }>;
  return rows.map((row) => row.id);
}

describe('CollabRetentionService（07 协作与治理批次 4 T4.1 / T4.3 / T4.4）', () => {
  beforeAll(async () => {
    fixture = await createWritingFixture();
    ds = fixture.dataSource;
  }, 120_000);

  afterAll(async () => {
    await destroyWritingFixture(fixture);
  });

  beforeEach(async () => {
    // 夹具章节之外的章节随用例创建，统一清理（级联删除其快照与修订集）
    await ds.query('DELETE FROM chapters WHERE work_id = $1 AND id <> $2', [fixture.workId, fixture.chapterId]);
    await ds.query('DELETE FROM revision_sets');
    await ds.query('DELETE FROM version_snapshots');
    await ds.query('DELETE FROM notifications');
    await ds.query('DELETE FROM audit_logs');
  });

  it('空库：三类都删 0，不写 audit_cleanup 审计', async () => {
    const result = await buildService({}).run();
    expect(result).toEqual({ audit_deleted: 0, notifications_deleted: 0, snapshots_deleted: 0, total_deleted: 0, skipped: [] });
    expect(await auditRows()).toHaveLength(0);
  });

  it('审计与通知：只删过保留期的行；清理前先写 audit_cleanup（计划条数 + 时间窗 + 系统主体）；重跑删 0', async () => {
    const oldAuditA = await insertAudit('todo_status', daysAgo(400));
    const oldAuditB = await insertAudit('comment_reply', daysAgo(366));
    const recentAudit = await insertAudit('todo_status', daysAgo(10));
    const unreadOld = await insertNotification(null, daysAgo(100));
    const unreadKept = await insertNotification(null, daysAgo(50));
    const readOld = await insertNotification(daysAgo(40), daysAgo(100));
    const readRecent = await insertNotification(daysAgo(10), daysAgo(200));

    const result = await buildService({}).run();
    expect(result).toMatchObject({ audit_deleted: 2, notifications_deleted: 2, snapshots_deleted: 0, total_deleted: 4, skipped: [] });

    const rows = await auditRows();
    expect(rows.map((row) => row.id)).toContain(recentAudit);
    expect(rows.map((row) => row.id)).not.toContain(oldAuditA);
    expect(rows.map((row) => row.id)).not.toContain(oldAuditB);
    const cleanup = rows.filter((row) => row.action === 'audit_cleanup');
    expect(cleanup).toHaveLength(1);
    const record = cleanup[0]!;
    expect(record.actor_id).toBeNull();
    expect(record.detail.planned).toEqual({ audit_logs: 2, notifications: 2, version_snapshots: 0 });
    expect(record.detail.skipped).toEqual([]);
    expect(record.detail.retention_days).toEqual({ audit_logs: 365, notifications_unread: 90, notifications_read: 30 });
    const window = record.detail.window as Record<string, string>;
    expect(Date.parse(window.audit_before as string)).toBeGreaterThan(Date.now() - 366 * DAY_MS);
    expect(Date.parse(window.notification_unread_before as string)).toBeGreaterThan(Date.now() - 91 * DAY_MS);
    expect(Date.parse(window.notification_read_before as string)).toBeGreaterThan(Date.now() - 31 * DAY_MS);

    expect((await notificationIds()).sort()).toEqual([unreadKept, readRecent].sort());
    expect(await notificationIds()).not.toContain(unreadOld);
    expect(await notificationIds()).not.toContain(readOld);

    // 幂等：重跑删 0；上一轮写的 audit_cleanup 行 created_at=now，不在窗口内
    const again = await buildService({}).run();
    expect(again).toMatchObject({ audit_deleted: 0, notifications_deleted: 0, snapshots_deleted: 0, total_deleted: 0 });
    expect((await auditRows()).map((row) => row.action).sort()).toEqual(['audit_cleanup', 'todo_status']);
  });

  it('快照：六类保护永不清理；其余按每章最近 N 个裁剪，各章窗口独立；重跑删 0', async () => {
    const chapterA = await insertChapter(3, 100);
    const chapterB = await insertChapter(1, 101);
    // revision_sets.status 库级取值：pending / partially_resolved / resolved（后两者之外即进行中）
    const resolvedSet = await insertRevisionSet(chapterA, 'resolved');
    const pendingSet = await insertRevisionSet(chapterA, 'pending');
    const partialSet = await insertRevisionSet(chapterA, 'partially_resolved');
    const resolvedB = await insertRevisionSet(chapterB, 'resolved');

    const protectedIds = [
      await insertSnapshot({ chapterId: chapterA, versionNo: 1, changeType: 'manual', note: '手动存档' }),
      await insertSnapshot({ chapterId: chapterA, versionNo: 2, changeType: 'auto', note: ROLLBACK_PRE_SNAPSHOT_NOTE }),
      await insertSnapshot({ chapterId: chapterA, versionNo: 3, changeType: 'auto', note: 'AI 接受前自动快照', revisionSetId: resolvedSet }),
      await insertSnapshot({ chapterId: chapterA, versionNo: 4, changeType: 'auto', note: ROLLBACK_POST_SNAPSHOT_NOTE, revisionSetId: resolvedSet }),
      await insertSnapshot({ chapterId: chapterA, versionNo: 5, changeType: 'auto', note: 'AI 接受前自动快照', revisionSetId: pendingSet }),
      await insertSnapshot({ chapterId: chapterA, versionNo: 61, changeType: 'auto', note: 'AI 接受前自动快照', revisionSetId: partialSet }),
      await insertSnapshot({ chapterId: chapterA, versionNo: 6, changeType: 'auto', note: 'AI 接受前自动快照', revisionSetId: resolvedSet })
    ];
    // 第 7 个（v6）是回滚目标：靠 version_rollback 审计识别
    await insertAudit('version_rollback', daysAgo(10), { chapter_id: chapterA, target_version_no: 6, base_version: 9 }, 'revision_set');
    // 可裁剪：A 章 54 个（v7–v60）→ 窗口 50 之外删 4；B 章 3 个 → 全在窗口内
    const prunableA: string[] = [];
    for (let version = 7; version <= 60; version += 1) {
      prunableA.push(await insertSnapshot({ chapterId: chapterA, versionNo: version, changeType: 'auto', note: 'AI 接受前自动快照', revisionSetId: resolvedSet }));
    }
    const prunableB: string[] = [];
    for (let version = 2; version <= 4; version += 1) {
      prunableB.push(await insertSnapshot({ chapterId: chapterB, versionNo: version, changeType: 'auto', note: 'AI 接受前自动快照', revisionSetId: resolvedB }));
    }

    const result = await buildService({}).run();
    expect(result).toMatchObject({ audit_deleted: 0, notifications_deleted: 0, snapshots_deleted: 4, total_deleted: 4 });

    const remaining = await snapshotIds();
    for (const id of protectedIds) expect(remaining).toContain(id);
    for (const id of prunableB) expect(remaining).toContain(id);
    // 每章按 version_no 倒序保留最近 50 个可裁剪快照：v11–v60 保留，v7–v10 删除
    const deleted = prunableA.filter((id) => !remaining.includes(id));
    expect(deleted).toEqual(prunableA.slice(0, 4));
    expect(remaining).toHaveLength(protectedIds.length + prunableA.length - 4 + prunableB.length);

    const cleanup = (await auditRows()).find((row) => row.action === 'audit_cleanup');
    expect(cleanup?.detail.planned).toEqual({ audit_logs: 0, notifications: 0, version_snapshots: 4 });
    expect(cleanup?.detail.version_snapshot_keep).toBe(50);

    const again = await buildService({}).run();
    expect(again).toMatchObject({ snapshots_deleted: 0, total_deleted: 0 });
  });

  it('快照窗口可配：keep=2 时每章只留最近 2 个可裁剪快照', async () => {
    const chapter = await insertChapter(0, 102);
    const set = await insertRevisionSet(chapter, 'resolved');
    const ids: string[] = [];
    for (let version = 1; version <= 5; version += 1) {
      ids.push(await insertSnapshot({ chapterId: chapter, versionNo: version, changeType: 'auto', note: 'AI 接受前自动快照', revisionSetId: set }));
    }
    const result = await buildService({ versionSnapshotKeep: 2 }).run();
    expect(result.snapshots_deleted).toBe(3);
    const remaining = await snapshotIds();
    expect(ids.filter((id) => remaining.includes(id)).sort()).toEqual([ids[3], ids[4]].sort());
  });

  it('批量上限与单次上限：batchSize=2、perRunLimit=3 → 恰删 3；再次运行继续删剩余', async () => {
    for (let index = 0; index < 5; index += 1) await insertAudit('todo_status', daysAgo(400));
    const first = await buildService({ batchSize: 2, perRunLimit: 3 }).run();
    expect(first.audit_deleted).toBe(3);
    expect((await auditRows()).filter((row) => row.action === 'todo_status')).toHaveLength(2);
    const second = await buildService({ batchSize: 2, perRunLimit: 3 }).run();
    expect(second.audit_deleted).toBe(2);
    expect((await auditRows()).filter((row) => row.action === 'todo_status')).toHaveLength(0);
  });

  it('单次上限跨类分配：perRunLimit=2 且审计已占满 → 通知本轮不删', async () => {
    await insertAudit('todo_status', daysAgo(400));
    await insertNotification(null, daysAgo(100));
    const result = await buildService({ perRunLimit: 2 }).run();
    expect(result).toMatchObject({ audit_deleted: 1, notifications_deleted: 1 });
    expect(await notificationIds()).toHaveLength(0);
  });

  it('0 = 关闭：三类键为 0 时不删、结果列入 skipped、不写审计', async () => {
    await insertAudit('todo_status', daysAgo(400));
    await insertNotification(null, daysAgo(100));
    const chapter = await insertChapter(0, 103);
    await insertSnapshot({ chapterId: chapter, versionNo: 1, changeType: 'auto', note: 'AI 接受前自动快照' });
    const result = await buildService({ auditRetentionDays: 0, notificationRetentionDays: 0, notificationReadRetentionDays: 0, versionSnapshotKeep: 0 }).run();
    expect(result).toEqual({
      audit_deleted: 0,
      notifications_deleted: 0,
      snapshots_deleted: 0,
      total_deleted: 0,
      skipped: ['audit_logs', 'notifications', 'version_snapshots'] satisfies CollabRetentionTable[]
    });
    expect((await auditRows()).map((row) => row.action)).toEqual(['todo_status']);
    expect(await notificationIds()).toHaveLength(1);
    expect(await snapshotIds()).toHaveLength(1);
  });

  it('只关一类：审计键为 0 时只跳过审计，通知与快照照常清理并写入 skipped', async () => {
    await insertAudit('todo_status', daysAgo(400));
    await insertNotification(null, daysAgo(100));
    const result = await buildService({ auditRetentionDays: 0 }).run();
    expect(result).toMatchObject({ audit_deleted: 0, notifications_deleted: 1, skipped: ['audit_logs'] });
    expect((await auditRows()).map((row) => row.action).sort()).toEqual(['audit_cleanup', 'todo_status']);
  });

  it('perRunLimit=0：本次不删、不写审计、skipped 为空（不是关闭，是本次额度为 0）', async () => {
    await insertAudit('todo_status', daysAgo(400));
    const result = await buildService({ perRunLimit: 0 }).run();
    expect(result).toEqual({ audit_deleted: 0, notifications_deleted: 0, snapshots_deleted: 0, total_deleted: 0, skipped: [] });
    expect((await auditRows()).map((row) => row.action)).toEqual(['todo_status']);
  });
});
