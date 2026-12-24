import { describe, expect, it } from 'vitest';
import { createRevisionSetRequestSchema, listNotificationsQuerySchema } from './revision';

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

  it('rejects a type outside the enum', () => {
    expect(listNotificationsQuerySchema.safeParse({ type: 'bogus' }).success).toBe(false);
  });
});
