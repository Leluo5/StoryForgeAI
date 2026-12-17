import { describe, expect, it } from 'vitest';
import {
  CONSISTENCY_RULE_CODES,
  CONSISTENCY_RULE_SEVERITY,
  consistencyCheckRequestSchema,
  consistencyFindingPatchRequestSchema,
  consistencyFindingSchema
} from './consistency';

const uuid = () => crypto.randomUUID();

function finding(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    run_id: uuid(),
    rule_code: 'chapter_empty',
    severity: 'P2',
    entity_type: 'chapter',
    entity_id: uuid(),
    chapter_id: uuid(),
    message: '章节没有任何文字内容',
    suggestion: '补充正文或删除空章',
    status: 'open',
    fingerprint: 'a'.repeat(64),
    ignore_count: 0,
    created_at: '2026-12-17T08:00:00.000Z',
    jump: { tab: 'write', chapter_id: uuid(), node_id: null },
    ...overrides
  };
}

describe('consistency contracts', () => {
  it('六条规则齐全，严重度与设计一致', () => {
    expect(CONSISTENCY_RULE_CODES).toHaveLength(6);
    expect(CONSISTENCY_RULE_SEVERITY.relation_interval_overlap).toBe('P0');
    expect(CONSISTENCY_RULE_SEVERITY.node_without_anchor).toBe('P2');
  });

  it('检查请求支持按规则分批灰度；按章检查必须带 chapter_id', () => {
    expect(consistencyCheckRequestSchema.parse({}).scope).toBe('work');
    expect(consistencyCheckRequestSchema.parse({ rules: ['chapter_empty'] }).rules).toEqual(['chapter_empty']);
    expect(consistencyCheckRequestSchema.safeParse({ rules: [] }).success).toBe(false);
    expect(consistencyCheckRequestSchema.safeParse({ scope: 'chapter' }).success).toBe(false);
    expect(consistencyCheckRequestSchema.safeParse({ scope: 'chapter', chapter_id: uuid() }).success).toBe(true);
  });

  it('忽略必须带原因，修复不需原因', () => {
    expect(consistencyFindingPatchRequestSchema.safeParse({ status: 'ignored' }).success).toBe(false);
    expect(consistencyFindingPatchRequestSchema.safeParse({ status: 'ignored', ignore_reason: '有意为之' }).success).toBe(true);
    expect(consistencyFindingPatchRequestSchema.safeParse({ status: 'fixed' }).success).toBe(true);
  });

  it('finding 指纹固定 64 位；状态只允许 open/ignored/fixed', () => {
    expect(consistencyFindingSchema.parse(finding())).toBeTruthy();
    expect(consistencyFindingSchema.safeParse(finding({ fingerprint: 'short' })).success).toBe(false);
    expect(consistencyFindingSchema.safeParse(finding({ status: 'done' })).success).toBe(false);
    expect(consistencyFindingSchema.safeParse(finding({ ignore_count: 3 })).success).toBe(true);
  });
});
