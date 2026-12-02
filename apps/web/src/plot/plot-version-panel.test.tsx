import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { PlotNode, PlotTree, PlotVersion, PlotVersionDiff } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import type { PlotClient } from './plot-client';
import { PlotStoreProvider } from './plot-workspace';
import { PlotVersionPanel, formatVersionTime, versionSummaryText } from './plot-version-panel';

const workId = '11111111-1111-4111-8111-111111111111';
const treeId = '22222222-2222-4222-8222-222222222222';
const authorId = '44444444-4444-4444-8444-444444444444';
const now = new Date().toISOString();

const tree: PlotTree = {
  id: treeId, work_id: workId, title: '主线', source: 'manual',
  schema_version: 2, version: 1, created_at: now, updated_at: now
};

function node(overrides: Partial<PlotNode> & Pick<PlotNode, 'id' | 'title'>): PlotNode {
  return {
    tree_id: treeId, parent_id: null, branch_id: null, sibling_order: 0, summary: null, content: '',
    attributes: {}, position: { x: 0, y: 0 }, group_id: null, origin: 'manual',
    created_at: now, updated_at: now, ...overrides
  };
}

function version(overrides: Partial<PlotVersion> & Pick<PlotVersion, 'id' | 'version_no'>): PlotVersion {
  return {
    tree_id: treeId, parent_version_no: null, restored_from_version_no: null, change_type: 'manual',
    note: '', diff_summary: {}, created_by: authorId, created_at: now, ...overrides
  };
}

const baseTree = { tree, nodes: [node({ id: 'a', title: '开端' })], links: [], groups: [] };

function makeClient(overrides: Record<string, unknown> = {}): PlotClient {
  return {
    fetchTree: vi.fn(async () => baseTree),
    listVersions: vi.fn(async () => ({ versions: [] })),
    createVersion: vi.fn(),
    diffVersion: vi.fn(),
    rollbackVersion: vi.fn(),
    ...overrides
  } as unknown as PlotClient;
}

function renderPanel(client: PlotClient) {
  return render(
    <PlotStoreProvider workId={workId} client={client}>
      <PlotVersionPanel />
    </PlotStoreProvider>
  );
}

describe('PlotVersionPanel', () => {
  it('版本列表按版本号倒序展示类型徽标、时间与差异摘要', async () => {
    const client = makeClient({
      listVersions: vi.fn(async () => ({
        versions: [
          version({
            id: 'v3', version_no: 3, change_type: 'rollback', note: '回滚到版本 1',
            diff_summary: { removed_nodes: 2, added_nodes: 1 }
          }),
          version({ id: 'v2', version_no: 2, change_type: 'auto', note: '回滚前自动保存' }),
          version({ id: 'v1', version_no: 1, change_type: 'manual', note: '确认第三幕' })
        ]
      }))
    });
    renderPanel(client);

    expect(await screen.findByText('V3')).toBeVisible();
    const rows = screen.getAllByRole('listitem');
    expect(within(rows[0]!).getByText('回滚', { selector: 'span' })).toBeVisible();
    expect(within(rows[0]!).getByText(/1 个新增节点 · 2 个删除节点/)).toBeVisible();
    expect(within(rows[1]!).getByText('自动')).toBeVisible();
    expect(within(rows[2]!).getByText('手动')).toBeVisible();
    expect(within(rows[2]!).getByText('确认第三幕')).toBeVisible();
    // 时间统一为本地 YYYY-MM-DD HH:mm，避免 locale 差异
    expect(within(rows[2]!).getByText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)).toBeVisible();
  });

  it('保存版本只提交备注，成功后清空输入并插入列表', async () => {
    const saved = version({ id: 'v9', version_no: 9, note: '确认第三幕结构' });
    const client = makeClient({
      listVersions: vi.fn(async () => ({ versions: [version({ id: 'v1', version_no: 1 })] })),
      createVersion: vi.fn(async () => ({ version: saved }))
    });
    renderPanel(client);

    await screen.findByText('V1');
    await userEvent.type(screen.getByLabelText(/备注/), '确认第三幕结构');
    await userEvent.click(screen.getByRole('button', { name: '保存版本' }));

    await waitFor(() => expect(client.createVersion).toHaveBeenCalledWith(workId, '确认第三幕结构'));
    expect(await screen.findByText('V9')).toBeVisible();
    expect(screen.getByLabelText(/备注/)).toHaveValue('');
  });

  it('对比展示计数与新增/删除节点清单', async () => {
    const diff: PlotVersionDiff = {
      base_version_no: 2,
      target_version_no: 3,
      added_nodes: [node({ id: 'new', title: '新增节点' })],
      removed_nodes: [node({ id: 'old', title: '被删节点' })],
      modified_nodes: [node({ id: 'mod', title: '修改节点' })],
      added_links: [],
      removed_links: [],
      added_branches: [],
      removed_branches: []
    };
    const client = makeClient({
      listVersions: vi.fn(async () => ({ versions: [version({ id: 'v2', version_no: 2 })] })),
      diffVersion: vi.fn(async () => diff)
    });
    renderPanel(client);

    await screen.findByText('V2');
    await userEvent.click(screen.getByRole('button', { name: '对比' }));

    await waitFor(() => expect(client.diffVersion).toHaveBeenCalledWith(workId, 2, 'current'));
    expect(await screen.findByText(/新增 1 节点 · 删除 1 节点 · 修改 1 节点/)).toBeVisible();
    // 明细默认折叠，按需展开；清单内容已渲染
    expect(screen.getByText('节点清单').closest('details')).not.toHaveAttribute('open');
    expect(screen.getByText('新增节点')).toBeInTheDocument();
    expect(screen.getByText('被删节点')).toBeInTheDocument();
    expect(screen.getByText('修改节点')).toBeInTheDocument();
  });

  it('回滚需二次确认且文案含删除节点数与关联锚点', async () => {
    const diff: PlotVersionDiff = {
      base_version_no: 2,
      target_version_no: 3,
      added_nodes: [node({ id: 'new-1', title: '新增一' }), node({ id: 'new-2', title: '新增二' })],
      removed_nodes: [],
      modified_nodes: [],
      added_links: [],
      removed_links: [],
      added_branches: [],
      removed_branches: []
    };
    const rollbackVersion = vi.fn(async () => ({
      changed: true, restored_to: 2, new_version_no: 4,
      removed_nodes: 2, added_nodes: 0, removed_anchors: 3
    }));
    const client = makeClient({
      listVersions: vi.fn(async () => ({ versions: [version({ id: 'v2', version_no: 2 })] })),
      diffVersion: vi.fn(async () => diff),
      rollbackVersion
    });
    renderPanel(client);

    await screen.findByText('V2');
    await userEvent.click(screen.getByRole('button', { name: '回滚' }));
    const dialog = await screen.findByRole('alertdialog', { name: '确认回滚版本' });
    expect(within(dialog).getByText(/将删除 2 个节点及其关联锚点/)).toBeVisible();
    expect(rollbackVersion).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: '确认回滚' }));
    await waitFor(() => expect(rollbackVersion).toHaveBeenCalledWith(workId, 2, 1));
    // 回滚后刷新整树与版本列表
    await waitFor(() => expect(client.fetchTree).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alertdialog', { name: '确认回滚版本' })).toBeNull();
    expect(await screen.findByText(/已回滚到版本 V2/)).toBeVisible();
  });

  it('保存版本失败不静默，保留输入便于重试', async () => {
    const client = makeClient({
      listVersions: vi.fn(async () => ({ versions: [version({ id: 'v1', version_no: 1 })] })),
      createVersion: vi.fn(async () => {
        throw new ApiError(422, 'PLOT_ROLLBACK_CONFIRM_REQUIRED', 'invalid', {}, 'r1');
      })
    });
    renderPanel(client);

    await screen.findByText('V1');
    const input = screen.getByLabelText(/备注/);
    await userEvent.type(input, '备注内容');
    fireEvent.click(screen.getByRole('button', { name: '保存版本' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('回滚需要二次确认');
    expect(input).toHaveValue('备注内容');
  });

  it('时间与摘要格式化函数对空值容错', () => {
    expect(formatVersionTime('not-a-date')).toBe('not-a-date');
    expect(versionSummaryText({})).toBe('无结构变化');
    expect(versionSummaryText({ added_nodes: 2, added_links: 1 })).toBe('2 个新增节点 · 1 个新增连线');
  });
});
