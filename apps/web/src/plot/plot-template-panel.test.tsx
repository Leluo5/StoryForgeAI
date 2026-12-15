import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type {
  KnowledgeEntryDetail,
  KnowledgeEntrySummary,
  PlotTemplateCommitResponse,
  PlotTemplateDraft
} from '@storyforge/contracts';
import { PlotTemplatePanel } from './plot-template-panel';
import type { PlotClient } from './plot-client';

// M3c-6 T19 节拍模板面板（节拍表落树设计 §7.1–§7.3）：
// 模板列表 → 预览对话框（落点 / 节拍勾选）→ 预览链 → 提交或丢弃。

const workId = '11111111-1111-4111-8111-111111111111';
const entryId = '22222222-2222-4222-8222-222222222222';
const rootId = '33333333-3333-4333-8333-333333333333';

const summary = {
  id: entryId,
  title: '英雄之旅',
  entry_type: 'plot_template',
  structure_status: 'ready'
} as unknown as KnowledgeEntrySummary;

const beats = [1, 2, 3].map((order) => ({
  name: `节拍${order}`,
  order,
  description: `说明${order}`,
  purpose: `目的${order}`
}));

const detail = {
  id: entryId,
  title: '英雄之旅',
  library_scope: 'global',
  entry_type: 'plot_template',
  structure_status: 'ready',
  structured: { structure_name: '英雄之旅', description: '', beats }
} as unknown as KnowledgeEntryDetail;

const draft: PlotTemplateDraft = {
  id: '44444444-4444-4444-8444-444444444444',
  work_id: workId,
  source: 'template',
  input_text: '英雄之旅',
  status: 'pending',
  payload: {
    template_entry_id: entryId,
    structure_name: '英雄之旅',
    beats,
    target: { mode: 'branch', root_node_id: rootId, branch_name: '英雄之旅' },
    skipped_orders: [3],
    preview: [
      { temp_id: 'beat-0', title: '节拍1', parent_temp_id: null, summary: '目的1' },
      { temp_id: 'beat-1', title: '节拍2', parent_temp_id: 'beat-0', summary: '目的2' }
    ]
  },
  created_at: '2026-12-16T00:00:00.000Z',
  updated_at: '2026-12-16T00:00:00.000Z',
  expires_at: '2026-12-23T00:00:00.000Z'
};

const commitResult: PlotTemplateCommitResponse = {
  draft_id: draft.id,
  branch_id: '55555555-5555-4555-8555-555555555555',
  node_ids: ['66666666-6666-4666-8666-666666666666', '77777777-7777-4777-8777-777777777777'],
  skipped_orders: [3],
  version: 2
};

function makeKnowledge(items: KnowledgeEntrySummary[] = [summary]) {
  return {
    listEntries: vi.fn(async (query: { scope: string }) => ({
      items: query.scope === 'global' ? items : [],
      total: query.scope === 'global' ? items.length : 0,
      next_cursor: null
    })),
    fetchEntry: vi.fn(async () => detail)
  };
}

function makeClient(options: { hasTree?: boolean; previewError?: Error } = {}): PlotClient {
  const hasTree = options.hasTree ?? true;
  return {
    fetchTree: vi.fn(async () => ({
      tree: hasTree ? { id: 't', version: 1 } : null,
      nodes: hasTree ? [{ id: rootId, title: '开端', branch_id: null }] : [],
      links: [],
      groups: []
    })),
    previewTemplateDraft: vi.fn(async () => {
      if (options.previewError) throw options.previewError;
      return { draft };
    }),
    commitTemplateDraft: vi.fn(async () => commitResult),
    discardTemplateDraft: vi.fn(async () => ({
      draft: { ...draft, status: 'discarded' as const }
    })),
    getTemplateDraft: vi.fn(async () => ({ draft }))
  } as unknown as PlotClient;
}

describe('PlotTemplatePanel', () => {
  it('未选择模板时列出模板与来源标识', async () => {
    render(<PlotTemplatePanel workId={workId} client={makeClient()} knowledge={makeKnowledge()} />);
    expect(await screen.findByText('英雄之旅')).toBeInTheDocument();
    expect(screen.getByText('结构化完成')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '使用模板' })).toBeInTheDocument();
  });

  it('没有模板时给出空态提示', async () => {
    render(<PlotTemplatePanel workId={workId} client={makeClient()} knowledge={makeKnowledge([])} />);
    expect(await screen.findByText(/还没有情节模板/)).toBeInTheDocument();
  });

  it('打开对话框后节拍默认全选；无树时只能新建树', async () => {
    render(
      <PlotTemplatePanel workId={workId} client={makeClient({ hasTree: false })} knowledge={makeKnowledge()} />
    );
    await userEvent.click(await screen.findByRole('button', { name: '使用模板' }));
    const dialog = await screen.findByRole('dialog', { name: '应用节拍模板' });
    expect(dialog).toBeInTheDocument();
    const checkboxes = screen.getAllByRole('checkbox');
    expect(checkboxes).toHaveLength(3);
    expect(checkboxes.every((box) => (box as HTMLInputElement).checked)).toBe(true);
    expect(screen.getByRole('radio', { name: '新建树' })).toBeChecked();
    expect(screen.getByRole('radio', { name: '新分支' })).toBeDisabled();
  });

  it('取消勾选后预览只提交选中的 beat_orders', async () => {
    const client = makeClient();
    render(<PlotTemplatePanel workId={workId} client={client} knowledge={makeKnowledge()} />);
    await userEvent.click(await screen.findByRole('button', { name: '使用模板' }));
    await userEvent.click(await screen.findByRole('checkbox', { name: /3\. 节拍3/ }));
    await userEvent.click(screen.getByRole('button', { name: '预览' }));

    await waitFor(() =>
      expect(client.previewTemplateDraft).toHaveBeenCalledWith(workId, {
        entry_id: entryId,
        target: { mode: 'branch', root_node_id: rootId, branch_name: '英雄之旅' },
        beat_orders: [1, 2]
      })
    );
    expect(await screen.findByRole('list', { name: '预览节拍链' })).toBeInTheDocument();
    expect((await screen.findByRole('status')).textContent).toContain('跳过 1 个');
  });

  it('提交调用 commit 并回调结果', async () => {
    const client = makeClient();
    const onCommitted = vi.fn();
    render(
      <PlotTemplatePanel workId={workId} client={client} knowledge={makeKnowledge()} onCommitted={onCommitted} />
    );
    await userEvent.click(await screen.findByRole('button', { name: '使用模板' }));
    await userEvent.click(await screen.findByRole('button', { name: '预览' }));
    await userEvent.click(await screen.findByRole('button', { name: '提交落树' }));

    await waitFor(() => expect(client.commitTemplateDraft).toHaveBeenCalledWith(workId, draft.id));
    expect(onCommitted).toHaveBeenCalledWith(commitResult);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('丢弃草稿回到配置态并提示树未改变', async () => {
    const client = makeClient();
    render(<PlotTemplatePanel workId={workId} client={client} knowledge={makeKnowledge()} />);
    await userEvent.click(await screen.findByRole('button', { name: '使用模板' }));
    await userEvent.click(await screen.findByRole('button', { name: '预览' }));
    await userEvent.click(await screen.findByRole('button', { name: '丢弃草稿' }));

    await waitFor(() => expect(client.discardTemplateDraft).toHaveBeenCalledWith(workId, draft.id));
    expect(screen.queryByRole('list', { name: '预览节拍链' })).toBeNull();
    expect(await screen.findByText(/草稿已丢弃/)).toBeInTheDocument();
  });

  it('预览失败显示错误', async () => {
    const client = makeClient({ previewError: new Error('节拍超过上限') });
    render(<PlotTemplatePanel workId={workId} client={client} knowledge={makeKnowledge()} />);
    await userEvent.click(await screen.findByRole('button', { name: '使用模板' }));
    await userEvent.click(await screen.findByRole('button', { name: '预览' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('节拍超过上限');
  });
});
