import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlotTree } from '@storyforge/contracts';
import type { FeatureFlagKey } from '../editor/feature-flags';
import type { PlotClient } from './plot-client';
import { PlotStoreProvider, PlotWorkspace } from './plot-workspace';

// D-4=A（T3.2）：草稿抽屉入口受 plot.generationDrafts 控制——关闭时不渲染入口、零请求

const flagState = vi.hoisted(() => ({ generationDrafts: false }));

vi.mock('../editor/feature-flags', async () => {
  const actual = await vi.importActual<typeof import('../editor/feature-flags')>('../editor/feature-flags');
  return {
    ...actual,
    readFeatureFlag: (key: FeatureFlagKey) =>
      key === 'plot.generationDrafts' ? flagState.generationDrafts : actual.readFeatureFlag(key)
  };
});

const workId = '11111111-1111-4111-8111-111111111111';
const now = new Date().toISOString();
const tree: PlotTree = {
  id: '22222222-2222-4222-8222-222222222222', work_id: workId, title: '主线', source: 'manual',
  schema_version: 1, version: 1, created_at: now, updated_at: now
};

function makeClient(): { client: PlotClient; listGenerations: ReturnType<typeof vi.fn> } {
  const listGenerations = vi.fn(async () => ({ drafts: [], total: 0, page: 1, page_size: 20 }));
  const base = {
    fetchTree: vi.fn(async () => ({ tree, nodes: [], links: [], groups: [] })),
    listGenerations,
    getGeneration: vi.fn(),
    discardGeneration: vi.fn()
  };
  return { client: base as unknown as PlotClient, listGenerations };
}

function renderWorkspace(client: PlotClient): void {
  render(
    <PlotStoreProvider workId={workId} client={client}>
      <PlotWorkspace />
    </PlotStoreProvider>
  );
}

beforeEach(() => {
  flagState.generationDrafts = false;
});

describe('剧情草稿抽屉入口开关（D-4=A）', () => {
  it('开关关闭时工具栏不渲染入口，也不请求草稿列表', async () => {
    const mocks = makeClient();
    renderWorkspace(mocks.client);

    await screen.findByRole('toolbar', { name: '剧情工具栏' });
    expect(screen.queryByRole('button', { name: '建树草稿' })).toBeNull();
    expect(mocks.listGenerations).not.toHaveBeenCalled();
  });

  it('开关打开后入口可见，点击才打开抽屉并拉取列表', async () => {
    flagState.generationDrafts = true;
    const mocks = makeClient();
    renderWorkspace(mocks.client);

    const entry = await screen.findByRole('button', { name: '建树草稿' });
    expect(mocks.listGenerations).not.toHaveBeenCalled();

    await userEvent.click(entry);

    expect(await screen.findByRole('region', { name: '建树草稿' })).toBeVisible();
    await waitFor(() => expect(mocks.listGenerations).toHaveBeenCalledWith(workId, {
      status: ['pending', 'succeeded'],
      page: 1,
      page_size: 20
    }));
    expect(await screen.findByText('暂无草稿，发起一次自动建树后可在草稿抽屉里重开。')).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: '关闭草稿抽屉' }));
    expect(screen.queryByRole('region', { name: '建树草稿' })).toBeNull();
  });
});
