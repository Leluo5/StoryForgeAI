import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DerivationSession, PlotNode, PlotTree } from '@storyforge/contracts';
import type { PlotClient, PlotSessionDetail } from './plot-client';
import { usePlotStore } from './plot-state';
import { PlotStoreProvider } from './plot-workspace';
import { PlotDerivationPanel } from './plot-derivation-panel';
import { getFeatureSettings } from '../settings/feature-settings-client';
import { FeatureSettingsProvider } from '../settings/feature-settings-context';
import { buildTestSnapshot } from '../settings/test-fixtures';

// W28 P1：推衍预览轮询上限读运行时生效值（plot.derivation_preview_poll_limit）

vi.mock('../settings/feature-settings-client', () => ({
  getFeatureSettings: vi.fn(),
  updateFeatureSettings: vi.fn(),
  resetFeatureSetting: vi.fn()
}));

const workId = '11111111-1111-4111-8111-111111111111';
const treeId = '22222222-2222-4222-8222-222222222222';
const now = new Date().toISOString();

const tree: PlotTree = {
  id: treeId, work_id: workId, title: '主线', source: 'manual',
  schema_version: 1, version: 1, created_at: now, updated_at: now
};

const startNode: PlotNode = {
  tree_id: treeId, id: 'a', title: '开场', parent_id: null, sibling_order: 0, summary: null, content: '',
  attributes: {}, position: { x: 0, y: 0 }, group_id: null, origin: 'manual',
  created_at: now, updated_at: now
};

const session: DerivationSession = {
  id: 'sess-1', work_id: workId, tree_id: treeId, start_node_id: 'a',
  place: '客栈', background: '主角被追杀', time_node: null,
  premise_node_ids: [], related_node_ids: [],
  characters: [{ name: '林澈', description: '剑客' }],
  random_enabled: true, random_character_enabled: true,
  status: 'running', step_index: 0, created_at: now, updated_at: now
};

/** 会话一直 running 且没有新步骤：轮询会跑满上限后提示稍后刷新 */
const stuckDetail: PlotSessionDetail = { session, steps: [], candidates: [] };

function makeClient(): { client: PlotClient; getDerivation: ReturnType<typeof vi.fn> } {
  const getDerivation = vi.fn(async () => stuckDetail);
  const base = {
    fetchTree: vi.fn(async () => ({ tree, nodes: [startNode], links: [], groups: [] })),
    createDerivation: vi.fn(async () => ({ session })),
    generateStep: vi.fn(async () => ({ task: { id: '' }, session })),
    getDerivation,
    createTree: vi.fn(), updateTree: vi.fn(), createNode: vi.fn(), updateNode: vi.fn(),
    deleteNode: vi.fn(), moveNode: vi.fn(), assignGroup: vi.fn(),
    updatePositions: vi.fn(async () => ({ updated: 0 })),
    createLink: vi.fn(), deleteLink: vi.fn(), createGroup: vi.fn(), updateGroup: vi.fn(),
    deleteGroup: vi.fn(), exportTree: vi.fn(), importTree: vi.fn(), updateDerivation: vi.fn(),
    createCandidate: vi.fn(), confirmCandidate: vi.fn(), rejectCandidate: vi.fn(),
    suggestDerivationCharacters: vi.fn(async () => ({ characters: [] }))
  };
  return { client: base as unknown as PlotClient, getDerivation };
}

/** 面板要求先选中起点节点 */
function SelectStart(): null {
  const store = usePlotStore();
  const firstId = store.data.nodes[0]?.id;
  useEffect(() => {
    if (firstId) store.selectNode(firstId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstId]);
  return null;
}

async function startDerivation(): Promise<ReturnType<typeof makeClient>> {
  const mocks = makeClient();
  render(
    <FeatureSettingsProvider>
      <PlotStoreProvider workId={workId} client={mocks.client}>
        <SelectStart />
        <PlotDerivationPanel workId={workId} client={mocks.client} pollIntervalMs={0} />
      </PlotStoreProvider>
    </FeatureSettingsProvider>
  );
  await userEvent.type(await screen.findByLabelText('场所'), '客栈');
  await userEvent.type(screen.getByLabelText('核心背景'), '主角被追杀');
  await userEvent.type(screen.getByLabelText('角色 1 名称'), '林澈');
  await userEvent.click(screen.getByRole('button', { name: '开始推衍' }));
  return mocks;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('推衍预览轮询上限接入（W28 P1）', () => {
  it('没有覆盖时仍按注册表默认 40 次轮询（默认行为不变）', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(buildTestSnapshot());
    const mocks = await startDerivation();

    expect(await screen.findByText('推衍任务仍在生成，请稍后刷新', undefined, { timeout: 5000 })).toBeVisible();
    // 开始推衍后立即刷新 1 次 + 轮询上限 40 次
    await waitFor(() => expect(mocks.getDerivation).toHaveBeenCalledTimes(41));
  });

  it('作者覆盖 plot.derivation_preview_poll_limit 后按覆盖值轮询', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'plot.derivation_preview_poll_limit': 3 })
    );
    const mocks = await startDerivation();

    expect(await screen.findByText('推衍任务仍在生成，请稍后刷新', undefined, { timeout: 5000 })).toBeVisible();
    await waitFor(() => expect(mocks.getDerivation).toHaveBeenCalledTimes(4));
  });
});
