import { describe, expect, it } from 'vitest';
import { createRevisionSetRequestSchema } from './revision';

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
