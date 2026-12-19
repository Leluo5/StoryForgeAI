import { describe, expect, it } from 'vitest';
import {
  CONSISTENCY_CHARACTER_RULE_CODES,
  CONSISTENCY_DEFAULT_RULE_CODES,
  CONSISTENCY_RULE_CODES,
  CONSISTENCY_RULE_LABEL,
  CONSISTENCY_RULE_SEVERITY,
  CONSISTENCY_RULE_VERSION,
  consistencyCheckRequestSchema,
  consistencyFindingPatchRequestSchema,
  consistencyFindingSchema,
  consistencyIgnorePutRequestSchema,
  consistencyIgnoreSchema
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
  it('W25a 六条 + 角色称呼四条，严重度与设计一致，规则版本升 v2', () => {
    expect(CONSISTENCY_DEFAULT_RULE_CODES).toHaveLength(6);
    expect(CONSISTENCY_CHARACTER_RULE_CODES).toHaveLength(4);
    expect(CONSISTENCY_RULE_CODES).toHaveLength(10);
    expect(CONSISTENCY_RULE_VERSION).toBe('v2');
    expect(CONSISTENCY_RULE_SEVERITY.relation_interval_overlap).toBe('P0');
    expect(CONSISTENCY_RULE_SEVERITY.node_without_anchor).toBe('P2');
    expect(CONSISTENCY_RULE_SEVERITY.character_archived_appearance).toBe('P1');
    expect(CONSISTENCY_RULE_SEVERITY.character_alias_unregistered).toBe('P2');
    expect(CONSISTENCY_RULE_LABEL.character_alias_mixed).toBe('称呼混用');
  });

  it('检查请求支持按规则分批灰度；按章检查必须带 chapter_id', () => {
    expect(consistencyCheckRequestSchema.parse({}).scope).toBe('work');
    expect(consistencyCheckRequestSchema.parse({ rules: ['chapter_empty'] }).rules).toEqual(['chapter_empty']);
    expect(consistencyCheckRequestSchema.parse({
      rules: ['character_alias_mixed', 'character_alias_ambiguous']
    }).rules).toEqual(['character_alias_mixed', 'character_alias_ambiguous']);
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

  it('#2 定位三字段可空且默认 null，旧客户端缺字段也能解析（无需版本协商）', () => {
    const parsed = consistencyFindingSchema.parse(finding());
    expect(parsed.paragraph_pid).toBeNull();
    expect(parsed.offset).toBeNull();
    expect(parsed.length).toBeNull();
    expect(parsed.suppressed).toBe(false);
    const located = consistencyFindingSchema.parse(finding({
      rule_code: 'character_alias_unregistered',
      entity_type: 'character',
      entity_id: null,
      paragraph_pid: 'p-1',
      offset: 3,
      length: 2,
      suppressed: true
    }));
    expect(located.entity_id).toBeNull();
    expect(located.paragraph_pid).toBe('p-1');
    expect(located.offset).toBe(3);
    expect(located.suppressed).toBe(true);
  });

  it('#3 忽略状态读写 schema：ignored/resolved 两态，PUT 置 ignored 必须带原因', () => {
    const ignore = {
      work_id: uuid(),
      rule_code: 'character_alias_mixed',
      fingerprint: 'b'.repeat(64),
      reason: '有意为之',
      status: 'ignored',
      updated_by: null,
      created_at: '2026-12-20T08:00:00.000Z',
      updated_at: '2026-12-20T08:00:00.000Z'
    };
    expect(consistencyIgnoreSchema.parse(ignore)).toBeTruthy();
    expect(consistencyIgnoreSchema.safeParse({ ...ignore, status: 'deleted' }).success).toBe(false);

    const body = { rule_code: 'character_alias_mixed', fingerprint: 'b'.repeat(64), reason: '有意为之' };
    expect(consistencyIgnorePutRequestSchema.parse(body).status).toBe('ignored');
    expect(consistencyIgnorePutRequestSchema.safeParse({ ...body, reason: '' }).success).toBe(false);
    expect(consistencyIgnorePutRequestSchema.safeParse({ ...body, fingerprint: 'short' }).success).toBe(false);
    expect(consistencyIgnorePutRequestSchema.parse({ ...body, status: 'resolved' }).status).toBe('resolved');
  });
});
