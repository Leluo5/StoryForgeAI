import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CharacterBoardResponse, CharacterMapTask } from '@storyforge/contracts';
import type { CharacterClient } from './character-client';
import { CharacterWorkspace } from './character-workspace';

// M4-T8 建图开关（character.map / 后端 CHARACTER_MAP，dual）：关闭时不渲染入口与面板、零 character-map 请求；
// 开启后入口与面板可用，既有面板用例（character-map-ai.test.tsx）在开启态零改动通过。

vi.mock('./character-client');

const flags = vi.hoisted(() => ({ map: false }));

vi.mock('../editor/feature-flags', async () => {
  const actual = await vi.importActual<typeof import('../editor/feature-flags')>('../editor/feature-flags');
  return {
    ...actual,
    readFeatureFlag: (key: string) => (key === 'character.map' ? flags.map : false)
  };
});

const workId = '11111111-1111-4111-8111-111111111111';
const viewId = 'vvvvvvvv-vvvv-4vvv-8vvv-vvvvvvvvvvvv';
const taskId = '22222222-2222-4222-8222-222222222222';
const userId = '33333333-3333-4333-8333-333333333333';

function uid(seed: number): string {
  return `00000000-0000-4000-8000-${seed.toString(16).padStart(12, '0')}`;
}

function makeBoard(): CharacterBoardResponse {
  return {
    view: { id: viewId, name: '默认视图', filters: {}, version: 1, is_default: true },
    characters: [
      { id: uid(1), name: '林墨', status: 'active', avatar_asset_id: null, six_dim: {} },
      { id: uid(2), name: '沈星河', status: 'active', avatar_asset_id: null, six_dim: {} }
    ],
    relations: [],
    relation_types: [],
    layout: []
  };
}

function makeTask(overrides: Partial<CharacterMapTask> = {}): CharacterMapTask {
  return {
    id: taskId,
    work_id: workId,
    chapter_id: null,
    scope: 'character_map',
    tool: 'character_map_generate',
    agent_id: null,
    input_summary: {},
    base_version: 0,
    status: 'succeeded',
    event_seq: 0,
    result_revision_set_id: null,
    error: null,
    attempts: 1,
    summary: {
      relations_considered: 2,
      relations_created: 1,
      relations_skipped_missing_char: 0,
      relations_skipped_self: 0,
      relations_skipped_dup: 1,
      relations_skipped_unknown_type: 0
    },
    created_by: userId,
    created_at: '2026-12-20T00:00:00Z',
    updated_at: '2026-12-20T00:00:00Z',
    ...overrides
  };
}

function makeClient(): CharacterClient {
  return {
    listViews: vi.fn(async () => [
      {
        id: viewId,
        work_id: workId,
        name: '默认视图',
        is_default: true,
        filters: {},
        version: 1,
        sort_order: 0,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z'
      }
    ]),
    getBoard: vi.fn(async () => makeBoard()),
    updateLayout: vi.fn(async () => ({ updated: 0 })),
    generateCharacterMap: vi.fn(async () => ({ aiTaskId: taskId })),
    getCharacterMapTask: vi.fn(async () => makeTask())
  } as unknown as CharacterClient;
}

async function renderWorkspace(client: CharacterClient): Promise<void> {
  render(<CharacterWorkspace workId={workId} client={client} enabled />);
  await screen.findByRole('button', { name: /林墨/ });
}

beforeEach(() => {
  flags.map = false;
});

describe('CharacterWorkspace · character.map 开关', () => {
  it('关闭态：不渲染 AI 建图入口与面板，且零 character-map 请求', async () => {
    const client = makeClient();
    await renderWorkspace(client);

    // 角色版图其它入口照旧，只有 AI 建图整组消失
    expect(screen.getByRole('button', { name: '画布' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'AI 建图' })).toBeNull();
    expect(screen.queryByRole('group', { name: 'AI 建图' })).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'AI 建图' })).toBeNull();

    expect(client.generateCharacterMap).not.toHaveBeenCalled();
    expect(client.getCharacterMapTask).not.toHaveBeenCalled();
  });

  it('开启态：入口可打开面板，只有点击「开始建图」才发请求', async () => {
    flags.map = true;
    const client = makeClient();
    await renderWorkspace(client);

    const entry = screen.getByRole('button', { name: 'AI 建图' });
    await userEvent.click(entry);

    const dialog = await screen.findByRole('dialog', { name: 'AI 建图' });
    expect(within(dialog).getByText(/不会新建角色/)).toBeVisible();
    // 打开面板本身不发请求（关闭态更不会发）
    expect(client.generateCharacterMap).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: '开始建图' }));

    await waitFor(() => expect(client.generateCharacterMap).toHaveBeenCalledTimes(1));
    expect(client.generateCharacterMap).toHaveBeenCalledWith(workId);
    await waitFor(() => expect(client.getCharacterMapTask).toHaveBeenCalledWith(workId, taskId));
    // 成功后增量补齐版图并给出完成提示（卷 S3：不重拉视图列表、不整页刷新）
    expect(await within(dialog).findByText(/建图完成：新增 1 条/)).toBeVisible();
    expect(await screen.findByText('AI 建图完成，版图已同步')).toBeVisible();
  });
});
