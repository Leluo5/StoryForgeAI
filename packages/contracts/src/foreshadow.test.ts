import { describe, expect, it } from 'vitest';
import {
  FORESHADOW_LIMIT,
  foreshadowCreateRequestSchema,
  foreshadowEventCreateRequestSchema,
  foreshadowListQuerySchema,
  foreshadowPatchRequestSchema,
  foreshadowSchema
} from './foreshadow';

const uuid = () => crypto.randomUUID();

function foreshadow(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    work_id: uuid(),
    node_id: null,
    title: '断剑',
    summary: '开场出现缺口断剑',
    importance: 'P1',
    status: 'planted',
    expected_payoff_chapter_id: uuid(),
    expected_payoff_chapter_title: '第三章',
    overdue: false,
    overdue_chapters: 0,
    created_by: uuid(),
    version: 1,
    created_at: '2026-12-17T08:00:00.000Z',
    updated_at: '2026-12-17T08:00:00.000Z',
    ...overrides
  };
}

describe('foreshadow contracts', () => {
  it('合法伏笔可解析；逾期字段必填', () => {
    expect(foreshadowSchema.parse(foreshadow())).toBeTruthy();
    expect(foreshadowSchema.safeParse(foreshadow({ overdue: undefined })).success).toBe(false);
    expect(foreshadowSchema.safeParse(foreshadow({ status: 'lost' })).success).toBe(false);
  });

  it('创建请求默认 P1；标题上限 120', () => {
    const parsed = foreshadowCreateRequestSchema.parse({ title: '断剑' });
    expect(parsed.importance).toBe('P1');
    expect(foreshadowCreateRequestSchema.safeParse({ title: '' }).success).toBe(false);
    expect(foreshadowCreateRequestSchema.safeParse({ title: 'x'.repeat(121) }).success).toBe(false);
  });

  it('修改请求允许清空计划回收章', () => {
    expect(foreshadowPatchRequestSchema.parse({ expected_payoff_chapter_id: null })).toEqual({
      expected_payoff_chapter_id: null
    });
    expect(foreshadowPatchRequestSchema.safeParse({ importance: 'P9' }).success).toBe(false);
  });

  it('追加事件不允许 planted；放弃必须填说明', () => {
    expect(foreshadowEventCreateRequestSchema.safeParse({ kind: 'planted' }).success).toBe(false);
    expect(foreshadowEventCreateRequestSchema.safeParse({ kind: 'abandoned' }).success).toBe(false);
    expect(foreshadowEventCreateRequestSchema.safeParse({ kind: 'abandoned', note: '改线了' }).success).toBe(true);
    expect(foreshadowEventCreateRequestSchema.parse({ kind: 'paid_off' }).kind).toBe('paid_off');
  });

  it('列表查询 overdue 只接受 true/false 字符串；硬上限常量为 500', () => {
    expect(foreshadowListQuerySchema.parse({ overdue: 'true' }).overdue).toBe('true');
    expect(foreshadowListQuerySchema.safeParse({ overdue: 'yes' }).success).toBe(false);
    expect(FORESHADOW_LIMIT).toBe(500);
  });
});
