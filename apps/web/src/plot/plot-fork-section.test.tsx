import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlotBranch, PlotNode, PlotTree } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import type { PlotClient, PlotDeriveFork } from './plot-client';
import { PlotForkSection, type ForkClient } from './plot-fork-section';
import { usePlotStore } from './plot-state';
import { PlotStoreProvider } from './plot-workspace';

// D-2=B 分叉推衍最小入口（剧情强化设计 §2.4）：列表 / 采纳 / 丢弃 / 开关与失败提示。

const flagState = vi.hoisted(() => ({ enabled: true }));

vi.mock('../editor/feature-flags', async () => {
  const actual = await vi.importActual<typeof import('../editor/feature-flags')>('../editor/feature-flags');
  return {
    ...actual,
    readFeatureFlag: (key: string) => (key === 'plot.deriveFork' ? flagState.enabled : false)
  };
});

const workId = '11111111-1111-4111-8111-111111111111';
const treeId = '22222222-2222-4222-8222-222222222222';
const branchUuid = '33333333-3333-4333-8333-333333333333';
const sessionId = 'sess-1';
const now = new Date().toISOString();

const tree: PlotTree = {
  id: treeId, work_id: workId, title: '主线', source: 'manual',
  schema_version: 1, version: 1, created_at: now, updated_at: now
};

const startNode: PlotNode = {
  tree_id: treeId, id: 'a', title: '开场', parent_id: null, sibling_order: 0, summary: null, content: '',
  attributes: {}, position: { x: 0, y: 0 }, group_id: null, origin: 'manual', created_at: now, updated_at: now
};

const branch: PlotBranch = {
  id: branchUuid, tree_id: treeId, parent_node_id: 'a', parent_branch_id: null,
  name: '支线甲', sort_order: 0, created_at: now, updated_at: now
};

function fork(status: PlotDeriveFork['status'], overrides: Partial<PlotDeriveFork> = {}): PlotDeriveFork {
  return {
    id: 'fork-1', session_id: sessionId, parent_step_id: 'step-1', fork_index: 1,
    fork_label: '分叉 A', status, result_content: status === 'ready' ? '主角追出客栈' : null,
    result_event: null, result_new_characters: [], result_branches: [],
    result_task_id: null, last_error: null, adopted_node_id: null,
    adopted_branch_id: null, adopted_at: null, created_at: now, updated_at: now,
    ...overrides
  };
}

interface Mocks {
  client: PlotClient;
  compareForks: ReturnType<typeof vi.fn>;
  createForks: ReturnType<typeof vi.fn>;
  adoptFork: ReturnType<typeof vi.fn>;
  discardFork: ReturnType<typeof vi.fn>;
  fetchTree: ReturnType<typeof vi.fn>;
}

function makeMocks(forks: PlotDeriveFork[], overrides: Partial<Record<keyof ForkClient, unknown>> = {}): Mocks {
  let adopted: PlotNode | null = null;
  const fetchTree = vi.fn(async () => ({
    tree,
    nodes: adopted ? [startNode, adopted] : [startNode],
    links: [],
    groups: [],
    branches: [branch]
  }));
  const compareForks = overrides.compareForks as ReturnType<typeof vi.fn>
    ?? vi.fn(async () => ({ session_id: sessionId, forks }));
  const createForks = overrides.createForks as ReturnType<typeof vi.fn>
    ?? vi.fn(async () => ({ forks }));
  const adoptFork = overrides.adoptFork as ReturnType<typeof vi.fn> ?? vi.fn(async () => {
    adopted = { ...startNode, id: 'created', title: '分叉 A' };
    return { fork: fork('adopted', { adopted_node_id: 'created' }), node_ids: ['created'], version: 2 };
  });
  const discardFork = overrides.discardFork as ReturnType<typeof vi.fn>
    ?? vi.fn(async () => ({ fork: fork('discarded') }));
  const client = {
    fetchTree, compareForks, createForks, adoptFork, discardFork,
    createTree: vi.fn(), updateTree: vi.fn(), createNode: vi.fn(), updateNode: vi.fn(),
    deleteNode: vi.fn(), moveNode: vi.fn(), assignGroup: vi.fn(),
    updatePositions: vi.fn(async () => ({ updated: 0 })),
    createLink: vi.fn(), deleteLink: vi.fn(), createGroup: vi.fn(), updateGroup: vi.fn(),
    deleteGroup: vi.fn(), exportTree: vi.fn(), importTree: vi.fn(),
    createBranch: vi.fn(), updateBranch: vi.fn(), deleteBranch: vi.fn(), reorderBranches: vi.fn(),
    createDerivation: vi.fn(), getDerivation: vi.fn(), updateDerivation: vi.fn(),
    generateStep: vi.fn(), updateStep: vi.fn(), createCandidate: vi.fn(),
    confirmCandidate: vi.fn(), rejectCandidate: vi.fn(),
    suggestDerivationCharacters: vi.fn(async () => ({ characters: [] }))
  } as unknown as PlotClient;
  return { client, compareForks, createForks, adoptFork, discardFork, fetchTree };
}

/** 面板要求先选中起点节点（采纳后选中新节点依赖 store.selectNode） */
function SelectStart(): null {
  const store = usePlotStore();
  const firstId = store.data.nodes[0]?.id;
  useEffect(() => {
    if (firstId) store.selectNode(firstId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstId]);
  return null;
}

function renderSection(mocks: Mocks, options: { paused?: boolean; latestStepId?: string | null } = {}) {
  render(
    <PlotStoreProvider workId={workId} client={mocks.client}>
      <SelectStart />
      <PlotForkSection
        workId={workId}
        sessionId={sessionId}
        latestStepId={options.latestStepId === undefined ? 'step-1' : options.latestStepId}
        paused={options.paused ?? true}
        client={mocks.client}
        pollIntervalMs={1_000_000}
      />
    </PlotStoreProvider>
  );
}

describe('PlotForkSection', () => {
  beforeEach(() => {
    flagState.enabled = true;
  });

  it('plot.deriveFork 关闭时不渲染入口且零请求', () => {
    flagState.enabled = false;
    const mocks = makeMocks([fork('ready')]);
    renderSection(mocks);
    expect(screen.queryByLabelText('分叉推衍')).toBeNull();
    expect(mocks.compareForks).not.toHaveBeenCalled();
  });

  it('列出会话内分叉、状态与结果摘要', async () => {
    const mocks = makeMocks([
      fork('ready'),
      fork('discarded', { id: 'fork-2', fork_label: '分叉 B', fork_index: 2 })
    ]);
    renderSection(mocks);

    const section = await screen.findByLabelText('分叉推衍');
    expect(mocks.compareForks).toHaveBeenCalledWith(workId, sessionId);
    expect(await within(section).findByText('分叉 A')).toBeInTheDocument();
    expect(within(section).getByText('分叉 B')).toBeInTheDocument();
    expect(within(section).getByText('待采纳')).toBeInTheDocument();
    expect(within(section).getByText('已丢弃')).toBeInTheDocument();
    expect(within(section).getByText('主角追出客栈')).toBeInTheDocument();
  });

  it('创建分叉时按最新步骤提交并刷新列表', async () => {
    const mocks = makeMocks([], {
      compareForks: vi.fn(async () => ({ session_id: sessionId, forks: [] })),
      createForks: vi.fn(async () => ({ forks: [fork('running')] }))
    });
    renderSection(mocks);

    await screen.findByLabelText('分叉推衍');
    await userEvent.click(await screen.findByRole('button', { name: '创建分叉' }));

    await waitFor(() => expect(mocks.createForks).toHaveBeenCalledWith(workId, sessionId, {
      parent_step_id: 'step-1',
      count: 2
    }));
    expect(await screen.findByText('已创建 1 条分叉，生成完成后可采纳')).toBeInTheDocument();
    expect(screen.getByText('生成中')).toBeInTheDocument();
  });

  it('采纳到主树：带期望版本请求、刷新剧情树并选中新节点', async () => {
    const mocks = makeMocks([fork('ready')]);
    renderSection(mocks);

    await userEvent.click(await screen.findByRole('button', { name: '采纳 分叉 A' }));

    await waitFor(() => expect(mocks.adoptFork).toHaveBeenCalledWith(workId, 'fork-1', {
      target: 'tree',
      expected_version: 1
    }));
    // 既有刷新链路：整树重载一次（挂载 + 采纳后各一次）
    await waitFor(() => expect(mocks.fetchTree).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('分叉已采纳到主树，剧情树已更新')).toBeInTheDocument();
  });

  it('采纳到剧情分支：透传 branch_id', async () => {
    const mocks = makeMocks([fork('ready')]);
    renderSection(mocks);

    await screen.findByLabelText('分叉推衍');
    await userEvent.click(screen.getByRole('radio', { name: '剧情分支' }));
    await userEvent.click(await screen.findByRole('button', { name: '采纳 分叉 A' }));

    await waitFor(() => expect(mocks.adoptFork).toHaveBeenCalledWith(workId, 'fork-1', {
      target: 'branch',
      branch_id: branchUuid,
      expected_version: 1
    }));
    expect(await screen.findByText('分叉已采纳到分支，剧情树已更新')).toBeInTheDocument();
  });

  it('丢弃分叉：只置只读状态，不刷新剧情树', async () => {
    const mocks = makeMocks([fork('ready')]);
    renderSection(mocks);

    await userEvent.click(await screen.findByRole('button', { name: '丢弃 分叉 A' }));

    await waitFor(() => expect(mocks.discardFork).toHaveBeenCalledWith(workId, 'fork-1'));
    expect(await screen.findByText('分叉已丢弃，剧情树保持不变')).toBeInTheDocument();
    expect(screen.getByText('已丢弃')).toBeInTheDocument();
    expect(mocks.fetchTree).toHaveBeenCalledTimes(1);
  });

  it('采纳失败时给出可读错误提示', async () => {
    const mocks = makeMocks([fork('ready')], {
      adoptFork: vi.fn(async () => {
        throw new ApiError(409, 'PLOT_FORK_NOT_READY', 'Fork has no result', {}, 'req-1');
      })
    });
    renderSection(mocks);

    await userEvent.click(await screen.findByRole('button', { name: '采纳 分叉 A' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('该分叉还没有生成结果，请等待生成完成');
    expect(mocks.fetchTree).toHaveBeenCalledTimes(1);
  });
});
