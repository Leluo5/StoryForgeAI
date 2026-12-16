import { describe, expect, it } from 'vitest';
import {
  plotGenerationSourceSchema,
  plotNodeAttributesSchema,
  plotNodeOriginSchema,
  plotTemplateCommitResponseSchema,
  plotTemplateDraftPayloadSchema,
  plotTemplateDraftSchema,
  plotTemplatePreviewRequestSchema
} from './plot';

// M3c-6 T18 节拍表落树契约（节拍表落树设计 §4.1–§5.1）。

const id = () => crypto.randomUUID();

const beat = (order: number) => ({
  name: `节拍${order}`,
  order,
  description: '说明',
  purpose: '目的'
});

const payload = {
  template_entry_id: id(),
  structure_name: '英雄之旅',
  beats: [beat(1), beat(2), beat(3)],
  target: { mode: 'branch' as const, root_node_id: id(), branch_name: '英雄之旅分支' },
  skipped_orders: [3],
  preview: [
    { temp_id: 'beat-0', title: '节拍1', parent_temp_id: null, summary: '目的' },
    { temp_id: 'beat-1', title: '节拍2', parent_temp_id: 'beat-0', summary: '目的' }
  ]
};

describe('plotTemplatePreviewRequestSchema', () => {
  it('接受 branch 与 tree 两种落点', () => {
    expect(
      plotTemplatePreviewRequestSchema.parse({
        entry_id: id(),
        target: { mode: 'branch', root_node_id: id() }
      }).target.mode
    ).toBe('branch');
    expect(
      plotTemplatePreviewRequestSchema.parse({ entry_id: id(), target: { mode: 'tree' }, beat_orders: [1, 2] })
        .beat_orders
    ).toEqual([1, 2]);
  });

  it('branch 缺 root_node_id 拒绝，tree 不接受多余键', () => {
    expect(
      plotTemplatePreviewRequestSchema.safeParse({ entry_id: id(), target: { mode: 'branch' } }).success
    ).toBe(false);
    expect(
      plotTemplatePreviewRequestSchema.safeParse({
        entry_id: id(),
        target: { mode: 'tree', root_node_id: id() }
      }).success
    ).toBe(false);
  });

  it('beat_orders 最多 60 个且必须正整数', () => {
    const orders = Array.from({ length: 61 }, (_, index) => index + 1);
    expect(
      plotTemplatePreviewRequestSchema.safeParse({
        entry_id: id(),
        target: { mode: 'tree' },
        beat_orders: orders
      }).success
    ).toBe(false);
    expect(
      plotTemplatePreviewRequestSchema.safeParse({
        entry_id: id(),
        target: { mode: 'tree' },
        beat_orders: [0]
      }).success
    ).toBe(false);
  });
});

describe('plotTemplateDraftPayloadSchema', () => {
  it('接受预览快照与跳过项', () => {
    const parsed = plotTemplateDraftPayloadSchema.parse(payload);
    expect(parsed.preview[1]?.parent_temp_id).toBe('beat-0');
    expect(parsed.skipped_orders).toEqual([3]);
  });

  it('committed 可选，提交后可带结果', () => {
    const committed = {
      branch_id: id(),
      node_ids: [id(), id()],
      version: 3
    };
    expect(plotTemplateDraftPayloadSchema.parse({ ...payload, committed }).committed?.version).toBe(3);
    expect(plotTemplateDraftPayloadSchema.parse(payload).committed).toBeUndefined();
  });

  it('preview 为空或 beats 超过 60 拒绝', () => {
    expect(plotTemplateDraftPayloadSchema.safeParse({ ...payload, preview: [] }).success).toBe(false);
    const many = Array.from({ length: 61 }, (_, index) => beat(index + 1));
    expect(plotTemplateDraftPayloadSchema.safeParse({ ...payload, beats: many }).success).toBe(false);
  });
});

describe('plotTemplateDraftSchema / commit response', () => {
  it('草稿字段齐全且 source 固定 template', () => {
    const parsed = plotTemplateDraftSchema.parse({
      id: id(),
      work_id: id(),
      source: 'template',
      input_text: '英雄之旅',
      status: 'pending',
      payload,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      expires_at: new Date().toISOString()
    });
    expect(parsed.source).toBe('template');
    expect(parsed.status).toBe('pending');
  });

  it('source 不是 template 时拒绝', () => {
    expect(
      plotTemplateDraftSchema.safeParse({
        id: id(),
        work_id: id(),
        source: 'outline',
        input_text: 'x',
        status: 'pending',
        payload,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        expires_at: new Date().toISOString()
      }).success
    ).toBe(false);
  });

  it('提交响应可表达 tree 模式（branch_id 为 null）', () => {
    const parsed = plotTemplateCommitResponseSchema.parse({
      draft_id: id(),
      branch_id: null,
      node_ids: [id()],
      skipped_orders: [],
      version: 2
    });
    expect(parsed.branch_id).toBeNull();
  });
});

describe('节点来源与属性扩展', () => {
  it('origin 接受 template，attributes 接受模板来源字段', () => {
    expect(plotNodeOriginSchema.parse('template')).toBe('template');
    const parsed = plotNodeAttributesSchema.parse({
      status: '未落笔',
      template_entry_id: id(),
      beat_order: 2
    });
    expect(parsed.beat_order).toBe(2);
    expect(plotNodeAttributesSchema.safeParse({ beat_order: 0 }).success).toBe(false);
  });

  it('草稿来源枚举接受 template', () => {
    expect(plotGenerationSourceSchema.parse('template')).toBe('template');
  });
});
