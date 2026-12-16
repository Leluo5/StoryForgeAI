import { describe, expect, it } from 'vitest';
import {
  PLOT_ANCHOR_BATCH_LIMIT,
  batchPlotAnchorRequestSchema,
  plotAnchorLifecycleItemSchema,
  plotAnchorLifecycleQuerySchema,
  rebindPlotAnchorRequestSchema,
  plotAnchorEventSchema,
  detachPlotAnchorRequestSchema
} from './plot-anchor-lifecycle';

const uuid = () => crypto.randomUUID();

function anchor(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    work_id: uuid(),
    node_id: uuid(),
    node_title: '夜访',
    chapter_id: uuid(),
    chapter_title: '第三章',
    chapter_version: 4,
    paragraph_pid: 'p-1',
    excerpt: '段首',
    status: 'invalid',
    invalid_reason: 'paragraph_missing',
    source: 'manual',
    invalidated_at: '2026-12-17T08:00:00.000Z',
    last_verified_at: '2026-12-17T08:00:00.000Z',
    verified_chapter_version: 4,
    created_at: '2026-12-17T07:00:00.000Z',
    ...overrides
  };
}

describe('plot-anchor-lifecycle contracts', () => {
  it('失效锚点记录通过；兼容旧数据（时间与原因可空）', () => {
    expect(plotAnchorLifecycleItemSchema.parse(anchor())).toBeTruthy();
    expect(
      plotAnchorLifecycleItemSchema.parse(
        anchor({ invalid_reason: null, invalidated_at: null, last_verified_at: null, verified_chapter_version: null })
      )
    ).toBeTruthy();
  });

  it('status / invalid_reason 非法值被拒绝', () => {
    expect(plotAnchorLifecycleItemSchema.safeParse(anchor({ status: 'gone' })).success).toBe(false);
    expect(plotAnchorLifecycleItemSchema.safeParse(anchor({ invalid_reason: 'unknown' })).success).toBe(false);
  });

  it('manual_detach 原因合法', () => {
    expect(plotAnchorLifecycleItemSchema.parse(anchor({ invalid_reason: 'manual_detach' })).invalid_reason).toBe(
      'manual_detach'
    );
  });

  it('重挂请求必须带 paragraph_pid；excerpt 可省略', () => {
    expect(rebindPlotAnchorRequestSchema.parse({ paragraph_pid: 'p-2' }).excerpt).toBeUndefined();
    expect(rebindPlotAnchorRequestSchema.parse({ paragraph_pid: 'p-2', excerpt: '段首' }).excerpt).toBe('段首');
    expect(rebindPlotAnchorRequestSchema.safeParse({ paragraph_pid: '' }).success).toBe(false);
    expect(rebindPlotAnchorRequestSchema.safeParse({ paragraph_pid: 'x'.repeat(37) }).success).toBe(false);
  });

  it('解除请求默认 manual_detach，其它原因拒绝', () => {
    expect(detachPlotAnchorRequestSchema.parse({}).reason).toBe('manual_detach');
    expect(detachPlotAnchorRequestSchema.safeParse({ reason: 'manual' }).success).toBe(false);
  });

  it('批量请求：上限 100，重挂必须带目标段落', () => {
    const ids = Array.from({ length: PLOT_ANCHOR_BATCH_LIMIT }, () => uuid());
    expect(batchPlotAnchorRequestSchema.safeParse({ action: 'detach', anchor_ids: ids }).success).toBe(true);
    expect(
      batchPlotAnchorRequestSchema.safeParse({ action: 'detach', anchor_ids: [...ids, uuid()] }).success
    ).toBe(false);
    expect(batchPlotAnchorRequestSchema.safeParse({ action: 'rebind', anchor_ids: [uuid()] }).success).toBe(false);
    expect(
      batchPlotAnchorRequestSchema.safeParse({ action: 'rebind', anchor_ids: [uuid()], paragraph_pid: 'p-3' }).success
    ).toBe(true);
  });

  it('查询参数只接受 active / invalid 与 uuid 章节', () => {
    expect(plotAnchorLifecycleQuerySchema.parse({})).toEqual({});
    expect(plotAnchorLifecycleQuerySchema.parse({ status: 'invalid', chapterId: uuid() }).status).toBe('invalid');
    expect(plotAnchorLifecycleQuerySchema.safeParse({ status: 'all' }).success).toBe(false);
    expect(plotAnchorLifecycleQuerySchema.safeParse({ chapterId: 'not-uuid' }).success).toBe(false);
  });

  it('事件动作与原因枚举封闭', () => {
    const event = {
      id: uuid(),
      anchor_id: uuid(),
      work_id: uuid(),
      action: 'rebind',
      from_pid: 'p-1',
      to_pid: 'p-2',
      chapter_id: uuid(),
      chapter_version: 5,
      reason: 'manual',
      actor_id: uuid(),
      created_at: '2026-12-17T08:00:00.000Z'
    };
    expect(plotAnchorEventSchema.parse(event)).toBeTruthy();
    expect(plotAnchorEventSchema.safeParse({ ...event, action: 'delete' }).success).toBe(false);
    expect(plotAnchorEventSchema.safeParse({ ...event, reason: 'other' }).success).toBe(false);
  });
});
