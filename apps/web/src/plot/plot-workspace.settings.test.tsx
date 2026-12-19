import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlotTree } from '@storyforge/contracts';
import type { PlotClient } from './plot-client';
import { PlotStoreProvider, PlotWorkspace } from './plot-workspace';
import { getFeatureSettings } from '../settings/feature-settings-client';
import { FeatureSettingsProvider } from '../settings/feature-settings-context';
import { buildTestSnapshot } from '../settings/test-fixtures';

// W28 P1：剧情画布最大缩放读运行时生效值（plot.zoom_max）

vi.mock('../settings/feature-settings-client', () => ({
  getFeatureSettings: vi.fn(),
  updateFeatureSettings: vi.fn(),
  resetFeatureSetting: vi.fn()
}));

const workId = '11111111-1111-4111-8111-111111111111';
const now = new Date().toISOString();
const tree: PlotTree = {
  id: '22222222-2222-4222-8222-222222222222', work_id: workId, title: '主线', source: 'manual',
  schema_version: 1, version: 1, created_at: now, updated_at: now
};

function makeClient(): PlotClient {
  const base = {
    fetchTree: vi.fn(async () => ({ tree: null, nodes: [], links: [], groups: [] })),
    createTree: vi.fn(async () => ({ tree, nodes: [], links: [], groups: [] })),
    updatePositions: vi.fn(async () => ({ updated: 0 }))
  };
  return base as unknown as PlotClient;
}

async function renderWorkspaceWithTree(): Promise<void> {
  render(
    <FeatureSettingsProvider>
      <PlotStoreProvider workId={workId} client={makeClient()}>
        <PlotWorkspace />
      </PlotStoreProvider>
    </FeatureSettingsProvider>
  );
  await userEvent.click(await screen.findByRole('button', { name: '新建空树' }));
  await screen.findByRole('toolbar', { name: '剧情工具栏' });
}

async function zoomInTimes(times: number): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await userEvent.click(screen.getByRole('button', { name: '放大画布' }));
  }
  await waitFor(() => expect(screen.getByLabelText('当前缩放')).toBeVisible());
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('剧情画布缩放上限接入（W28 P1）', () => {
  it('没有覆盖时仍按注册表默认 2 倍封顶（默认行为不变）', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(buildTestSnapshot());
    await renderWorkspaceWithTree();

    await zoomInTimes(12);

    expect(screen.getByLabelText('当前缩放')).toHaveTextContent('200%');
  });

  it('作者覆盖 plot.zoom_max 后按覆盖值封顶', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(buildTestSnapshot({ 'plot.zoom_max': 1.3 }));
    await renderWorkspaceWithTree();

    await zoomInTimes(6);

    expect(screen.getByLabelText('当前缩放')).toHaveTextContent('130%');
  });
});
