import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  MergePlotGenerationDiffResponse,
  PlotGenerationDiff,
  PlotGenerationDiffItem,
  PlotGenerationDraft,
  PlotTree
} from '@storyforge/contracts';
import { ApiError } from '../api/client';
import type { FeatureFlagKey } from '../editor/feature-flags';
import type { PlotClient } from './plot-client';
import { PlotDiffMergeSection, type DiffMergeClient } from './plot-diff-merge-section';
import { PlotStoreProvider } from './plot-workspace';

// D-3=A（T2.2）：增量差异合并入口——逐条勾选、默认全不勾、合并前自动存版、合并后可一键撤销

const flagState = vi.hoisted(() => ({ diffMerge: true }));

vi.mock('../editor/feature-flags', async () => {
  const actual = await vi.importActual<typeof import('../editor/feature-flags')>('../editor/feature-flags');
  return {
    ...actual,
    readFeatureFlag: (key: FeatureFlagKey) =>
      key === 'plot.diffMerge' ? flagState.diffMerge : actual.readFeatureFlag(key)
  };
});

const workId = '11111111-1111-4111-8111-111111111111';
const treeId = '22222222-2222-4222-8222-222222222222';
const matchedNodeId = '33333333-3333-4333-8333-333333333333';
const removedNodeId = '44444444-4444-4444-8444-444444444444';
const now = new Date().toISOString();

const tree: PlotTree = {
  id: treeId, work_id: workId, title: '主线', source: 'manual',
  schema_version: 1, version: 1, created_at: now, updated_at: now
};

const chapters = [
  { id: 'ch-1', title: '第一章 返乡' },
  { id: 'ch-2', title: '第二章 旧案' }
];

function item(
  id: string,
  change_type: PlotGenerationDiffItem['change_type'],
  overrides: Partial<PlotGenerationDiffItem> = {}
): PlotGenerationDiffItem {
  return {
    id,
    change_type,
    title: id,
    summary: null,
    content: '正文',
    parent_item_id: null,
    parent_node_id: null,
    matched_node_id: null,
    matched_title: null,
    match_reason: null,
    match_score: null,
    changed_fields: [],
    ...overrides
  };
}

const diff: PlotGenerationDiff = {
  draft_id: 'diff-1',
  work_id: workId,
  status: 'succeeded',
  source_range: { from_chapter_id: 'ch-1', to_chapter_id: 'ch-2', chapter_ids: ['ch-1', 'ch-2'] },
  added: [item('add-1', 'added', { title: '新章：渡口夜谈' })],
  modified: [
    item('mod-1', 'modified', {
      title: '旧案线索',
      matched_node_id: matchedNodeId,
      matched_title: '旧案',
      match_reason: 'title',
      match_score: 1,
      changed_fields: ['summary', 'content']
    })
  ],
  removed: [
    item('del-1', 'removed', {
      title: '多余支线',
      matched_node_id: removedNodeId,
      matched_title: '多余支线',
      match_reason: 'similarity',
      match_score: 0.82
    })
  ],
  counts: { added: 1, modified: 1, removed: 1 }
};

function draft(status: PlotGenerationDraft['status']): PlotGenerationDraft {
  return {
    id: 'diff-1',
    work_id: workId,
    source: 'novel_text',
    input_text: '章节区间正文',
    input_chapter_id: 'ch-1',
    status,
    payload: null,
    error: null,
    task_id: 'task-diff-1',
    source_range: { from_chapter_id: 'ch-1', to_chapter_id: 'ch-2', chapter_ids: ['ch-1', 'ch-2'] },
    created_at: now,
    updated_at: now
  };
}

function mergeResult(overrides: Partial<MergePlotGenerationDiffResponse> = {}): MergePlotGenerationDiffResponse {
  return {
    draft_id: 'diff-1',
    mode: 'apply_selected',
    changed: true,
    version: 2,
    pre_merge_version: 3,
    post_merge_version: 4,
    added_node_ids: ['node-new'],
    updated_node_ids: [],
    removed_node_ids: [],
    removed_anchors: 0,
    skipped_item_ids: [],
    ...overrides
  };
}

interface Mocks {
  client: PlotClient;
  createDiff: ReturnType<typeof vi.fn>;
  getDiff: ReturnType<typeof vi.fn>;
  mergeDiff: ReturnType<typeof vi.fn>;
  rollbackVersion: ReturnType<typeof vi.fn>;
  createVersion: ReturnType<typeof vi.fn>;
}

function makeMocks(merge?: ReturnType<typeof vi.fn>): Mocks {
  const createDiff = vi.fn(async () => ({ draft: draft('pending') }));
  const getDiff = vi.fn(async () => diff);
  const mergeDiff = merge ?? vi.fn(async () => mergeResult());
  const rollbackVersion = vi.fn(async () => ({
    changed: true,
    restored_to: 3,
    new_version_no: 5,
    removed_nodes: 1,
    added_nodes: 0,
    removed_anchors: 0
  }));
  const createVersion = vi.fn();
  const base = {
    fetchTree: vi.fn(async () => ({ tree, nodes: [], links: [], groups: [] })),
    listVersions: vi.fn(async () => ({ versions: [] })),
    createDiff,
    getDiff,
    mergeDiff,
    rollbackVersion,
    createVersion
  };
  return {
    client: base as unknown as PlotClient,
    createDiff,
    getDiff,
    mergeDiff,
    rollbackVersion,
    createVersion
  };
}

function renderSection(mocks: Mocks): void {
  render(
    <PlotStoreProvider workId={workId} client={mocks.client}>
      <PlotDiffMergeSection
        workId={workId}
        chapters={chapters}
        client={mocks.client as unknown as DiffMergeClient}
        pollIntervalMs={1}
      />
    </PlotStoreProvider>
  );
}

async function parseRange(mocks: Mocks): Promise<void> {
  await waitFor(() => expect(mocks.client.fetchTree).toHaveBeenCalled());
  await userEvent.selectOptions(screen.getByLabelText('起始章节'), 'ch-1');
  await userEvent.selectOptions(screen.getByLabelText('结束章节'), 'ch-2');
  await userEvent.click(screen.getByRole('button', { name: '解析区间差异' }));
  await screen.findByLabelText('合并差异 新章：渡口夜谈');
}

beforeEach(() => {
  flagState.diffMerge = true;
});

describe('剧情增量差异合并入口（D-3=A）', () => {
  it('plot.diffMerge 关闭时不渲染入口，也不发任何差异请求', async () => {
    flagState.diffMerge = false;
    const mocks = makeMocks();
    renderSection(mocks);

    await waitFor(() => expect(mocks.client.fetchTree).toHaveBeenCalled());
    expect(screen.queryByRole('region', { name: '增量重建' })).toBeNull();
    expect(screen.queryByRole('button', { name: '解析区间差异' })).toBeNull();
    expect(mocks.createDiff).not.toHaveBeenCalled();
    expect(mocks.getDiff).not.toHaveBeenCalled();
    expect(mocks.mergeDiff).not.toHaveBeenCalled();
  });

  it('解析后待增 / 待改 / 待删三类都可见且默认全部不勾选，空勾选时合并按钮禁用并说明', async () => {
    const mocks = makeMocks();
    renderSection(mocks);
    await parseRange(mocks);

    expect(screen.getByRole('group', { name: /待增（1）/ })).toBeVisible();
    expect(screen.getByRole('group', { name: /待改（1）/ })).toBeVisible();
    expect(screen.getByRole('group', { name: /待删（1）/ })).toBeVisible();
    expect(screen.getByText(/共 3 条差异/)).toBeVisible();

    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes).toHaveLength(3);
    expect(boxes.every((box) => !box.checked)).toBe(true);

    const mergeButton = screen.getByRole('button', { name: '合并所选差异' });
    expect(mergeButton).toBeDisabled();
    expect(screen.getByText('请至少勾选一项差异后再合并。')).toBeVisible();
    expect(mocks.mergeDiff).not.toHaveBeenCalled();
  });

  it('只勾待增项时按 add 动作提交', async () => {
    const mocks = makeMocks();
    renderSection(mocks);
    await parseRange(mocks);

    await userEvent.click(screen.getByLabelText('合并差异 新章：渡口夜谈'));
    await userEvent.click(screen.getByRole('button', { name: '合并所选差异' }));

    await waitFor(() => expect(mocks.mergeDiff).toHaveBeenCalledTimes(1));
    expect(mocks.mergeDiff).toHaveBeenCalledWith(workId, 'diff-1', {
      mode: 'apply_selected',
      items: [{ item_id: 'add-1', action: 'add' }]
    });
  });

  it('只勾待改项时按 update 动作提交，并展示命中信息与变更字段', async () => {
    const mocks = makeMocks();
    renderSection(mocks);
    await parseRange(mocks);

    expect(screen.getByText(/命中「旧案」· 标题命中 · 变更字段：概要、正文/)).toBeVisible();
    await userEvent.click(screen.getByLabelText('合并差异 旧案线索'));
    await userEvent.click(screen.getByRole('button', { name: '合并所选差异' }));

    await waitFor(() => expect(mocks.mergeDiff).toHaveBeenCalledTimes(1));
    expect(mocks.mergeDiff).toHaveBeenCalledWith(workId, 'diff-1', {
      mode: 'apply_selected',
      items: [{ item_id: 'mod-1', action: 'update' }]
    });
  });

  it('只勾待删项时按 delete 动作提交', async () => {
    const mocks = makeMocks();
    renderSection(mocks);
    await parseRange(mocks);

    await userEvent.click(screen.getByLabelText('合并差异 多余支线'));
    await userEvent.click(screen.getByRole('button', { name: '合并所选差异' }));

    await waitFor(() => expect(mocks.mergeDiff).toHaveBeenCalledTimes(1));
    expect(mocks.mergeDiff).toHaveBeenCalledWith(workId, 'diff-1', {
      mode: 'apply_selected',
      items: [{ item_id: 'del-1', action: 'delete' }]
    });
  });

  it('合并前自动存版本被调用（合并链路返回 pre_merge_version），前端不重复存版', async () => {
    const mocks = makeMocks();
    renderSection(mocks);
    await parseRange(mocks);

    await userEvent.click(screen.getByLabelText('合并差异 新章：渡口夜谈'));
    await userEvent.click(screen.getByRole('button', { name: '合并所选差异' }));

    expect(await screen.findByText(/合并前已自动保存版本 V3，可一键撤销/)).toBeVisible();
    expect(screen.getByRole('button', { name: '撤销合并（回到 V3）' })).toBeVisible();
    expect(mocks.mergeDiff).toHaveBeenCalledTimes(1);
    // 存版由合并端点在同一事务内完成，前端不再额外保存一份
    expect(mocks.createVersion).not.toHaveBeenCalled();
    // 合并后按既有刷新链路重载整树
    await waitFor(() => expect(mocks.client.fetchTree).toHaveBeenCalledTimes(2));
  });

  it('合并后可一键撤销回到合并前的版本', async () => {
    const mocks = makeMocks();
    renderSection(mocks);
    await parseRange(mocks);

    await userEvent.click(screen.getByLabelText('合并差异 旧案线索'));
    await userEvent.click(screen.getByRole('button', { name: '合并所选差异' }));
    const undoButton = await screen.findByRole('button', { name: '撤销合并（回到 V3）' });

    await userEvent.click(undoButton);

    await waitFor(() => expect(mocks.rollbackVersion).toHaveBeenCalledWith(workId, 3, 1));
    expect(await screen.findByText('已撤销合并，剧情树回到合并前版本 V3')).toBeVisible();
    expect(screen.queryByRole('button', { name: '撤销合并（回到 V3）' })).toBeNull();
  });

  it('合并失败给可读错误，已合并项不重复提交', async () => {
    const merge = vi.fn(async () => mergeResult());
    merge.mockRejectedValueOnce(new ApiError(409, 'PLOT_DIFF_ALREADY_MERGED', 'Diff already merged', {}, 'req-1'));
    const mocks = makeMocks(merge);
    renderSection(mocks);
    await parseRange(mocks);

    await userEvent.click(screen.getByLabelText('合并差异 新章：渡口夜谈'));
    await userEvent.click(screen.getByRole('button', { name: '合并所选差异' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('该批差异已合并，不能重复提交');

    // 失败后未落已合并标记，可修正后再次提交
    await userEvent.click(screen.getByRole('button', { name: '合并所选差异' }));
    await waitFor(() => expect(merge).toHaveBeenCalledTimes(2));

    // 成功后同一项标记已合并、勾选清空，按钮禁用，不再重复提交
    expect(await screen.findByText('已合并')).toBeVisible();
    expect(screen.getByLabelText('合并差异 新章：渡口夜谈')).toBeDisabled();
    expect(screen.getByRole('button', { name: '合并所选差异' })).toBeDisabled();
    expect(merge).toHaveBeenCalledTimes(2);
  });
});
