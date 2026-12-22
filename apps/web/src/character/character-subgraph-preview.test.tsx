// M3c-7 · 子图预览面板单测：阵营选择器 / 最多 3 个 / 载荷 / 空值不变 / D 与 no_seed 展示
import { describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CharacterBoardResponse, SubgraphPreviewResponse } from '@storyforge/contracts';
import type { CharacterSubgraphClient } from './character-subgraph-client';
import { CharacterSubgraphPreview } from './character-subgraph-preview';

const WORK_ID = '11111111-1111-4111-8111-111111111111';

type BoardCharacters = CharacterBoardResponse['characters'];

function makeCharacters(factions: (string | null)[]): BoardCharacters {
  return factions.map((faction, index) => ({
    id: `00000000-0000-4000-8000-00000000000${index}`,
    name: `角色${index + 1}`,
    status: 'active',
    avatar_asset_id: null,
    six_dim: { faction }
  })) as BoardCharacters;
}

function makeResult(overrides: Partial<SubgraphPreviewResponse['meta']> = {}): SubgraphPreviewResponse {
  return {
    nodes: [],
    edges: [],
    rendered: '',
    meta: {
      task_type: 'scene_write',
      strategy: 'E',
      seed_ids: [],
      node_count: 0,
      edge_count: 0,
      budget: 600,
      used: 0,
      truncated: false,
      degraded: false,
      reasons: [],
      tag_hits: [],
      extra_focus_ids: [],
      extra_entry_ids: [],
      merged_edges: [],
      missing_relations: [],
      unresolved_targets: [],
      ...overrides
    }
  };
}

function makeClient(result: SubgraphPreviewResponse = makeResult()): CharacterSubgraphClient {
  return { preview: vi.fn(async () => result) };
}

function renderPanel(client: CharacterSubgraphClient, factions: (string | null)[] = ['青云宗', '天机阁', null]) {
  render(
    <CharacterSubgraphPreview
      workId={WORK_ID}
      open
      characters={makeCharacters(factions)}
      client={client}
      onClose={() => {}}
    />
  );
}

describe('CharacterSubgraphPreview', () => {
  it('阵营选项取自角色 faction：去空白、去重，未填阵营不出现', () => {
    renderPanel(makeClient(), [' 青云宗 ', '青云宗', '天机阁', null, '  ']);
    expect(screen.getByRole('checkbox', { name: '青云宗' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '天机阁' })).toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    expect(screen.getByText('已选 0/3')).toBeInTheDocument();
  });

  it('最多选 3 个：达到上限后其余选项禁用', async () => {
    const user = userEvent.setup();
    renderPanel(makeClient(), ['青云宗', '天机阁', '血刀门', '散修盟']);
    for (const faction of ['青云宗', '天机阁', '血刀门']) {
      await user.click(screen.getByRole('checkbox', { name: faction }));
    }
    expect(screen.getByText('已选 3/3')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '散修盟' })).toBeDisabled();
    // 取消已选项后又能继续选
    await user.click(screen.getByRole('checkbox', { name: '青云宗' }));
    expect(screen.getByRole('checkbox', { name: '散修盟' })).toBeEnabled();
    expect(screen.getByText('已选 2/3')).toBeInTheDocument();
  });

  it('选中阵营后按契约下发 faction_names', async () => {
    const user = userEvent.setup();
    const client = makeClient();
    renderPanel(client);
    await user.click(screen.getByRole('checkbox', { name: '青云宗' }));
    await user.click(screen.getByRole('checkbox', { name: '天机阁' }));
    await user.click(screen.getByRole('button', { name: '生成预览' }));
    await waitFor(() => expect(client.preview).toHaveBeenCalledTimes(1));
    expect(client.preview).toHaveBeenCalledWith(WORK_ID, {
      task_type: 'scene_write',
      faction_names: ['青云宗', '天机阁']
    });
  });

  it('清空选择后下发空数组，回到原有策略', async () => {
    const user = userEvent.setup();
    const client = makeClient();
    renderPanel(client);
    await user.click(screen.getByRole('checkbox', { name: '青云宗' }));
    await user.click(screen.getByRole('button', { name: '清空选择' }));
    expect(screen.getByText('已选 0/3')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '生成预览' }));
    await waitFor(() => expect(client.preview).toHaveBeenCalledTimes(1));
    expect(client.preview).toHaveBeenCalledWith(WORK_ID, {
      task_type: 'scene_write',
      faction_names: []
    });
  });

  it('展示 meta.strategy 并突出策略 D（阵营切片）', async () => {
    const user = userEvent.setup();
    const client = makeClient(makeResult({ strategy: 'D', node_count: 2, edge_count: 1 }));
    renderPanel(client);
    await user.click(screen.getByRole('checkbox', { name: '青云宗' }));
    await user.click(screen.getByRole('button', { name: '生成预览' }));
    const value = await screen.findByText('阵营切片（D）');
    expect(value).toHaveAttribute('data-strategy', 'D');
  });

  it('无匹配种子时展示 no_seed 结果', async () => {
    const user = userEvent.setup();
    const client = makeClient(makeResult({ strategy: 'D', reasons: ['no_seed'] }));
    renderPanel(client);
    await user.click(screen.getByRole('checkbox', { name: '青云宗' }));
    await user.click(screen.getByRole('button', { name: '生成预览' }));
    const notice = await screen.findByText(/无匹配种子（no_seed）/);
    expect(notice).toHaveAttribute('data-reason', 'no_seed');
  });

  it('无阵营角色时提示且无选项', () => {
    renderPanel(makeClient(), [null, null]);
    expect(screen.getByText('当前作品还没有填写「阵营」的角色')).toBeInTheDocument();
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  });
});
