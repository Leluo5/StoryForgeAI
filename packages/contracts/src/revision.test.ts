import { describe, expect, it } from 'vitest';
import {
  auditLogSchema,
  createRevisionSetRequestSchema,
  listNotificationsQuerySchema,
  notificationSchema,
  notificationTypeSchema
} from './revision';

const operation = { type: 'insert', text: '正文' };

describe('createRevisionSetRequestSchema', () => {
  it('accepts a request without actor_type (source is decided by the endpoint)', () => {
    const parsed = createRevisionSetRequestSchema.parse({ base_version: 0, operations: [operation] });
    expect(parsed.base_version).toBe(0);
    expect(parsed.operations).toHaveLength(1);
    expect(parsed.actor_type).toBeUndefined();
  });

  it('still accepts a legacy actor_type value for backward compatibility', () => {
    // 旧客户端继续可调用；服务端忽略该值并按端点固定来源（见 RevisionController.createRevisionSet）
    for (const actorType of ['author', 'ai', 'import', 'rollback'] as const) {
      const parsed = createRevisionSetRequestSchema.parse({
        actor_type: actorType, base_version: 1, operations: [operation]
      });
      expect(parsed.actor_type).toBe(actorType);
    }
  });

  it('rejects an unknown actor_type and invalid payloads', () => {
    expect(createRevisionSetRequestSchema.safeParse({ actor_type: 'bogus', base_version: 0, operations: [operation] }).success)
      .toBe(false);
    expect(createRevisionSetRequestSchema.safeParse({ base_version: -1, operations: [operation] }).success).toBe(false);
    expect(createRevisionSetRequestSchema.safeParse({ base_version: 0, operations: [] }).success).toBe(false);
  });
});

describe('notificationTypeSchema', () => {
  it('accepts the three types that have a producer', () => {
    // assign / task_result 由 TodoService 写入，system 由 AuthService 自动注册留存通知写入
    for (const type of ['assign', 'task_result', 'system'] as const) {
      expect(notificationTypeSchema.parse(type)).toBe(type);
    }
  });

  it('rejects the retired mention type (D-8=A: no producer)', () => {
    expect(notificationTypeSchema.safeParse('mention').success).toBe(false);
  });

  it('parses a notification row with a linked_object snapshot', () => {
    const parsed = notificationSchema.parse({
      id: '33333333-3333-4333-8333-333333333333',
      recipient_id: '11111111-1111-4111-8111-111111111111',
      type: 'assign',
      linked_object: { kind: 'todo', id: 'todo-1', label: '校对' },
      content: '你被指派了待办「校对」',
      read_at: null,
      created_at: '2026-12-24T10:00:00.000Z'
    });
    expect(parsed.type).toBe('assign');
    expect(parsed.linked_object?.label).toBe('校对');
  });
});

describe('listNotificationsQuerySchema', () => {
  it('accepts a notification type filter from the contract enum', () => {
    // 批次 2 T2.3：类型筛选走服务端分页过滤，避免只在当前页里筛出「假空态」
    for (const type of ['assign', 'task_result', 'system'] as const) {
      expect(listNotificationsQuerySchema.parse({ type }).type).toBe(type);
    }
  });

  it('keeps type optional so old clients stay compatible', () => {
    const parsed = listNotificationsQuerySchema.parse({});
    expect(parsed.type).toBeUndefined();
    expect(parsed.unread_only).toBeUndefined();
  });

  it('parses unread_only three states explicitly (F-11)', () => {
    // T1.5：'false' 必须解析为 false（旧 z.coerce.boolean() 会把它强转成 true）
    expect(listNotificationsQuerySchema.parse({ unread_only: 'false' }).unread_only).toBe(false);
    expect(listNotificationsQuerySchema.parse({ unread_only: 'true' }).unread_only).toBe(true);
    // 缺省不过滤；布尔值保持向后兼容
    expect(listNotificationsQuerySchema.parse({}).unread_only).toBeUndefined();
    expect(listNotificationsQuerySchema.parse({ unread_only: true }).unread_only).toBe(true);
    expect(listNotificationsQuerySchema.parse({ unread_only: false }).unread_only).toBe(false);
    expect(listNotificationsQuerySchema.safeParse({ unread_only: 'bogus' }).success).toBe(false);
  });

  it('rejects a type outside the enum', () => {
    expect(listNotificationsQuerySchema.safeParse({ type: 'bogus' }).success).toBe(false);
  });
});

describe('auditLogSchema', () => {
  const base = {
    id: '11111111-1111-4111-8111-111111111111',
    actor_id: '22222222-2222-4222-8222-222222222222',
    action: 'comment_reply',
    target_type: 'comment_thread',
    target_id: '33333333-3333-4333-8333-333333333333',
    detail: {},
    created_at: '2026-12-25T00:00:00.000Z'
  };

  it('parses a work-scoped audit log with work_id (T1.2 / D-5=B)', () => {
    const parsed = auditLogSchema.parse({ ...base, work_id: '44444444-4444-4444-8444-444444444444' });
    expect(parsed.work_id).toBe('44444444-4444-4444-8444-444444444444');
  });

  it('accepts null work_id for account-level audit logs', () => {
    expect(auditLogSchema.parse({ ...base, work_id: null }).work_id).toBeNull();
  });

  it('rejects a non-uuid work_id', () => {
    expect(auditLogSchema.safeParse({ ...base, work_id: 'not-a-uuid' }).success).toBe(false);
  });
});
