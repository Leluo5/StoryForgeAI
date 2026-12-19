import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlotGenerationDraft, PlotNode, PlotTree } from '@storyforge/contracts';
import type { PlotClient } from './plot-client';
import { PlotStoreProvider } from './plot-workspace';
import { PlotGenerationPreview } from './plot-generation-preview';
import { getFeatureSettings } from '../settings/feature-settings-client';
import { FeatureSettingsProvider } from '../settings/feature-settings-context';
import { buildTestSnapshot } from '../settings/test-fixtures';

// W28 P1：自动建树预览轮询上限读运行时生效值（plot.generation_preview_poll_limit）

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

function node(id: string, title: string): PlotNode {
  return {
    tree_id: treeId, id, title, parent_id: null, sibling_order: 0, summary: null, content: '',
    attributes: {}, position: { x: 0, y: 0 }, group_id: null, origin: 'manual',
    created_at: now, updated_at: now
  };
}

/** 草稿一直 pending：轮询会跑满上限后提示稍后重新打开 */
const pendingDraft: PlotGenerationDraft = {
  id: 'draft-1', work_id: workId, source: 'outline', task_id: null,
  status: 'pending', payload: null, error: null,
  created_at: now, updated_at: now
} as unknown as PlotGenerationDraft;

function makeClient(): { client: PlotClient; getGeneration: ReturnType<typeof vi.fn> } {
  const getGeneration = vi.fn(async () => ({ draft: pendingDraft }));
  const base = {
    fetchTree: vi.fn(async () => ({ tree, nodes: [node('a', '开场')], links: [], groups: [] })),
    createGeneration: vi.fn(async () => ({ draft: pendingDraft })),
    getGeneration,
    updateGeneration: vi.fn(),
    commitGeneration: vi.fn(),
    discardGeneration: vi.fn(),
    updatePositions: vi.fn(async () => ({ updated: 0 }))
  };
  return { client: base as unknown as PlotClient, getGeneration };
}

async function startGeneration(): Promise<ReturnType<typeof makeClient>> {
  const mocks = makeClient();
  render(
    <FeatureSettingsProvider>
      <PlotStoreProvider workId={workId} client={mocks.client}>
        <PlotGenerationPreview
          workId={workId}
          client={mocks.client}
          onClose={() => {}}
          pollIntervalMs={0}
          loadChapters={async () => []}
        />
      </PlotStoreProvider>
    </FeatureSettingsProvider>
  );
  await userEvent.type(await screen.findByLabelText('大纲内容'), '第一章：主角登场，卷入纷争。');
  await userEvent.click(screen.getByRole('button', { name: '开始解析' }));
  return mocks;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('自动建树轮询上限接入（W28 P1）', () => {
  it('没有覆盖时仍按注册表默认 30 次轮询（默认行为不变）', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(buildTestSnapshot());
    const mocks = await startGeneration();

    expect(await screen.findByText('解析仍在进行，请稍后重新打开发起解析查看进度', undefined, { timeout: 5000 }))
      .toBeVisible();
    await waitFor(() => expect(mocks.getGeneration).toHaveBeenCalledTimes(30));
  });

  it('作者覆盖 plot.generation_preview_poll_limit 后按覆盖值轮询', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'plot.generation_preview_poll_limit': 2 })
    );
    const mocks = await startGeneration();

    expect(await screen.findByText('解析仍在进行，请稍后重新打开发起解析查看进度', undefined, { timeout: 5000 }))
      .toBeVisible();
    await waitFor(() => expect(mocks.getGeneration).toHaveBeenCalledTimes(2));
  });
});
