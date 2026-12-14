import { describe, expect, it } from 'vitest';
import {
  chapterHookCheckupIssueSchema,
  chapterHookCheckupResponseSchema,
  chapterHookCreateRequestSchema,
  chapterHookListQuerySchema,
  chapterHookPatchRequestSchema,
  chapterHookSchema,
  chapterHookSeveritySchema,
  chapterHookStrengthSchema,
  chapterHookStatusSchema,
  chapterHookTypeSchema
} from './chapter-hook';

const uuid = () => crypto.randomUUID();

function hook(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    chapter_id: uuid(),
    slot: 1,
    hook_type: 'info_gap',
    strength: 2,
    status: 'planned',
    payoff_chapter_id: null,
    note: '主角身世悬念',
    created_at: '2026-12-02T08:00:00.000Z',
    updated_at: '2026-12-02T08:00:00.000Z',
    ...overrides
  };
}

describe('chapter-hook contracts', () => {
  it('合法钩子记录通过 strict schema', () => {
    expect(chapterHookSchema.parse(hook())).toBeTruthy();
  });

  it('payoff_chapter_id 为 uuid 时通过；note 允许空串', () => {
    expect(chapterHookSchema.parse(hook({ payoff_chapter_id: uuid(), note: '' }))).toBeTruthy();
  });

  it('hook_type 非法值被拒绝', () => {
    for (const invalid of ['plot', 'foreshadow', '', 1]) {
      expect(chapterHookSchema.safeParse(hook({ hook_type: invalid })).success).toBe(false);
    }
  });

  it('strength 越界（0 / 4 / 非整数）被拒绝', () => {
    for (const invalid of [0, 4, 1.5, '2']) {
      expect(chapterHookSchema.safeParse(hook({ strength: invalid })).success).toBe(false);
    }
  });

  it('status 非法值被拒绝', () => {
    for (const invalid of ['open', 'closed', '', 2]) {
      expect(chapterHookSchema.safeParse(hook({ status: invalid })).success).toBe(false);
    }
  });

  it('slot 越界（0 / 4 / 非整数）被拒绝', () => {
    for (const invalid of [0, 4, 1.5, '1']) {
      expect(chapterHookSchema.safeParse(hook({ slot: invalid })).success).toBe(false);
    }
  });

  it('note 超过 500 字被拒绝', () => {
    expect(chapterHookSchema.safeParse(hook({ note: 'x'.repeat(501) })).success).toBe(false);
    expect(chapterHookSchema.safeParse(hook({ note: 'x'.repeat(500) })).success).toBe(true);
  });

  it('strict：多余字段被拒绝', () => {
    expect(chapterHookSchema.safeParse(hook({ extra: 'nope' })).success).toBe(false);
  });

  it('必填字段缺失被拒绝', () => {
    const { id: _id, ...rest } = hook();
    expect(chapterHookSchema.safeParse(rest).success).toBe(false);
  });

  it('枚举 schema 各自约束取值', () => {
    expect(chapterHookTypeSchema.parse('twist')).toBe('twist');
    expect(chapterHookStatusSchema.parse('paid')).toBe('paid');
    expect(chapterHookStrengthSchema.parse(3)).toBe(3);
    expect(chapterHookTypeSchema.safeParse('mystery').success).toBe(false);
    expect(chapterHookStatusSchema.safeParse('planted2').success).toBe(false);
    expect(chapterHookStrengthSchema.safeParse(0).success).toBe(false);
  });

  it('新建请求：合法通过，slot 不在请求内', () => {
    expect(
      chapterHookCreateRequestSchema.parse({ hook_type: 'crisis', strength: 3 })
    ).toEqual({ hook_type: 'crisis', strength: 3 });
    expect(
      chapterHookCreateRequestSchema.parse({
        hook_type: 'twist',
        strength: 2,
        payoff_chapter_id: uuid(),
        note: '反转'
      })
    ).toBeTruthy();
    expect(chapterHookCreateRequestSchema.safeParse({ hook_type: 'x', strength: 1 }).success).toBe(false);
    expect(chapterHookCreateRequestSchema.safeParse({ hook_type: 'emotion' }).success).toBe(false);
  });

  it('修改请求：空补丁被拒绝，合法部分更新通过', () => {
    expect(chapterHookPatchRequestSchema.safeParse({}).success).toBe(false);
    expect(chapterHookPatchRequestSchema.parse({ status: 'planted' })).toEqual({ status: 'planted' });
    expect(
      chapterHookPatchRequestSchema.parse({ status: 'paid', payoff_chapter_id: uuid() })
    ).toBeTruthy();
    // confirm 单独存在即视为至少一项
    expect(chapterHookPatchRequestSchema.parse({ confirm: true })).toEqual({ confirm: true });
  });

  it('体检问题项：合法通过，多余字段与非法严重度被拒绝', () => {
    const issue = {
      code: 'HK-01',
      severity: 'warning',
      chapter_id: uuid(),
      hook_id: null,
      message: '连续 3 章强钩'
    };
    expect(chapterHookCheckupIssueSchema.parse(issue)).toBeTruthy();
    expect(chapterHookCheckupIssueSchema.safeParse({ ...issue, extra: 1 }).success).toBe(false);
    expect(chapterHookCheckupIssueSchema.safeParse({ ...issue, severity: 'warn' }).success).toBe(false);
    expect(chapterHookCheckupIssueSchema.safeParse({ ...issue, chapter_id: null }).success).toBe(true);
    expect(chapterHookSeveritySchema.safeParse('error').success).toBe(true);
    expect(chapterHookSeveritySchema.safeParse('high').success).toBe(false);
  });

  it('体检响应：合法通过，extra 字段被拒绝', () => {
    const response = {
      issues: [
        { code: 'HK-01', severity: 'warning', chapter_id: uuid(), hook_id: null, message: '强钩疲劳' }
      ],
      summary: { total: 1, errors: 0, warnings: 1, infos: 0 }
    };
    expect(chapterHookCheckupResponseSchema.parse(response)).toBeTruthy();
    expect(chapterHookCheckupResponseSchema.safeParse({ ...response, extra: 1 }).success).toBe(false);
    expect(chapterHookCheckupResponseSchema.parse({ issues: [], summary: { total: 0, errors: 0, warnings: 0, infos: 0 } })).toBeTruthy();
  });

  it('作品级列表查询：过滤字段合法，未传与非法值分别处理', () => {
    expect(chapterHookListQuerySchema.parse({})).toEqual({});
    expect(chapterHookListQuerySchema.parse({ status: 'planted', type: 'crisis', strength: 3 })).toBeTruthy();
    expect(chapterHookListQuerySchema.safeParse({ status: 'planted', strength: 0 }).success).toBe(false);
    expect(chapterHookListQuerySchema.safeParse({ status: 'nope' }).success).toBe(false);
    expect(chapterHookListQuerySchema.safeParse({ extra: 1 }).success).toBe(false);
  });
});
