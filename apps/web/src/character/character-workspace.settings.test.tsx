import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CharacterBoardResponse } from '@storyforge/contracts';
import type { CharacterClient } from './character-client';
import { CharacterWorkspace } from './character-workspace';
import { getFeatureSettings } from '../settings/feature-settings-client';
import { FeatureSettingsProvider } from '../settings/feature-settings-context';
import { buildTestSnapshot } from '../settings/test-fixtures';

// W28 P1：角色画布最大缩放读运行时生效值（interface.character_zoom_max）

vi.mock('../settings/feature-settings-client', () => ({
  getFeatureSettings: vi.fn(),
  updateFeatureSettings: vi.fn(),
  resetFeatureSetting: vi.fn()
}));

const workId = '11111111-1111-4111-8111-111111111111';
const viewId = 'vvvvvvvv-vvvv-4vvv-8vvv-vvvvvvvvvvvv';

function makeClient(): CharacterClient {
  const board: CharacterBoardResponse = {
    view: { id: viewId, name: '默认视图', filters: {}, version: 1, is_default: true },
    characters: [],
    relations: [],
    relation_types: [],
    layout: []
  };
  return {
    listViews: vi.fn(async () => [
      { id: viewId, work_id: workId, name: '默认视图', is_default: true, filters: {}, version: 1, sort_order: 0, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }
    ]),
    getBoard: vi.fn(async () => board),
    updateLayout: vi.fn(async () => ({ updated: 0 })),
    updateView: vi.fn(async (_workId: string, targetViewId: string) => ({
      id: targetViewId, work_id: workId, name: '默认视图', is_default: true, filters: {}, version: 2, sort_order: 0,
      created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z'
    }))
  } as unknown as CharacterClient;
}

async function zoomInTimes(times: number): Promise<void> {
  await screen.findByRole('toolbar', { name: '角色版图工具栏' });
  for (let index = 0; index < times; index += 1) {
    await userEvent.click(screen.getByRole('button', { name: '放大画布' }));
  }
  await waitFor(() => expect(screen.getByLabelText('当前缩放')).toBeVisible());
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('角色画布缩放上限接入（W28 P1）', () => {
  it('没有覆盖时仍按注册表默认 2 倍封顶（默认行为不变）', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(buildTestSnapshot());
    render(
      <FeatureSettingsProvider>
        <CharacterWorkspace workId={workId} client={makeClient()} enabled />
      </FeatureSettingsProvider>
    );

    await zoomInTimes(12);

    expect(screen.getByLabelText('当前缩放')).toHaveTextContent('200%');
  });

  it('作者覆盖 interface.character_zoom_max 后按覆盖值封顶', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'interface.character_zoom_max': 1.3 })
    );
    render(
      <FeatureSettingsProvider>
        <CharacterWorkspace workId={workId} client={makeClient()} enabled />
      </FeatureSettingsProvider>
    );

    await zoomInTimes(6);

    expect(screen.getByLabelText('当前缩放')).toHaveTextContent('130%');
  });
});
