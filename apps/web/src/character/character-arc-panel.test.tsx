import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { CharacterArc, CharacterArcCheckupResponse, CharacterArcDetailResponse } from '@storyforge/contracts';
import { CharacterArcPanel } from './character-arc-panel';
import type { CharacterArcClient } from './character-arc-client';
import type { CharacterClient } from './character-client';

// M3c-6 T16 角色弧光看板（角色弧光绑定设计 §7.1 / §7.4）：新建、看板、移动事件、增删阶段、体检。

const workId = '11111111-1111-4111-8111-111111111111';
const characterId = '22222222-2222-4222-8222-222222222222';
const arcId = '33333333-3333-4333-8333-333333333333';

const stage = (position: number) => ({
  id: `4444444${position}-4444-4444-8444-444444444444`,
  name: ['起点', '转折', '低谷', '觉醒', '终局'][position - 1] ?? `阶段${position}`,
  position,
  description: ''
});

const arc: CharacterArc = {
  id: arcId,
  character_id: characterId,
  name: '林远·主线',
  description: '',
  status: 'active',
  stages: [1, 2, 3, 4, 5].map(stage),
  created_at: '2026-12-16T00:00:00.000Z',
  updated_at: '2026-12-16T00:00:00.000Z'
};

const detail: CharacterArcDetailResponse = {
  arc,
  events: [
    {
      id: '55555555-5555-4555-8555-555555555555',
      work_id: workId,
      character_id: characterId,
      title: '雨夜觉醒',
      content: '',
      event_time: null,
      plot_node_id: null,
      plot_node_title: null,
      chapter_id: '66666666-6666-4666-8666-666666666666',
      arc_stage_id: stage(4).id,
      status: 'active',
      archived_at: null,
      origin: 'manual',
      created_at: '2026-12-16T00:00:00.000Z',
      updated_at: '2026-12-16T00:00:00.000Z'
    }
  ]
};

const checkup: CharacterArcCheckupResponse = {
  issues: [
    {
      code: 'A-04',
      severity: 'info',
      character_id: characterId,
      arc_id: arcId,
      stage_id: stage(5).id,
      event_id: null,
      message: '未完成：终局阶段「终局」还没有推进事件'
    }
  ],
  summary: { total: 1, errors: 0, warnings: 0, infos: 1 }
};

function makeClient(overrides: Partial<CharacterArcClient> = {}): CharacterArcClient {
  return {
    listArcs: vi.fn(async () => [arc]),
    createArc: vi.fn(async () => arc),
    getArc: vi.fn(async () => detail),
    updateArc: vi.fn(async () => arc),
    replaceStages: vi.fn(async () => detail),
    checkup: vi.fn(async () => checkup),
    getNodeProgress: vi.fn(async () => []),
    ...overrides
  };
}

function makeGrowthClient(): CharacterClient {
  return {
    updateGrowthEvent: vi.fn(async () => ({ event: detail.events[0]! }))
  } as unknown as CharacterClient;
}

describe('CharacterArcPanel', () => {
  it('未建弧光时给出新建入口，创建后回到看板', async () => {
    let created = false;
    const client = makeClient({
      listArcs: vi.fn(async () => (created ? [arc] : [])),
      createArc: vi.fn(async () => {
        created = true;
        return arc;
      })
    });
    render(<CharacterArcPanel workId={workId} characterId={characterId} client={client} />);

    const button = await screen.findByRole('button', { name: '新建主弧光' });
    await userEvent.click(button);

    expect(client.createArc).toHaveBeenCalledWith(workId, characterId, { name: '主弧光', description: '' });
    expect(await screen.findByRole('list', { name: '弧光阶段看板' })).toBeInTheDocument();
    expect((await screen.findAllByText('4. 觉醒')).length).toBeGreaterThan(0);
  });

  it('按阶段展示推进事件与体检问题', async () => {
    const client = makeClient();
    render(<CharacterArcPanel workId={workId} characterId={characterId} client={client} />);

    expect(await screen.findByText('雨夜觉醒')).toBeInTheDocument();
    expect(screen.getByText('共 1 项：错误 0、警告 0、提示 1')).toBeInTheDocument();
    expect(screen.getByText('未完成：终局阶段「终局」还没有推进事件')).toBeInTheDocument();
    expect(client.checkup).toHaveBeenCalledWith(workId, characterId);
  });

  it('移动事件写回 arc_stage_id 且不触碰章节版本', async () => {
    const growthClient = makeGrowthClient();
    const client = makeClient();
    render(
      <CharacterArcPanel
        workId={workId}
        characterId={characterId}
        client={client}
        growthClient={growthClient}
      />
    );

    const select = await screen.findByRole('combobox', { name: '移动事件 雨夜觉醒' });
    await userEvent.selectOptions(select, stage(5).id);

    await waitFor(() =>
      expect(growthClient.updateGrowthEvent).toHaveBeenCalledWith(
        workId,
        characterId,
        detail.events[0]!.id,
        { arc_stage_id: stage(5).id }
      )
    );
  });

  it('归档弧光调用 PATCH status=archived', async () => {
    const client = makeClient();
    render(<CharacterArcPanel workId={workId} characterId={characterId} client={client} />);

    await userEvent.click(await screen.findByRole('button', { name: '归档弧光' }));
    expect(client.updateArc).toHaveBeenCalledWith(workId, arcId, { status: 'archived' });
  });

  it('新增阶段提交完整 6 阶段列表，7 个阶段时禁用', async () => {
    const client = makeClient();
    const { unmount } = render(
      <CharacterArcPanel workId={workId} characterId={characterId} client={client} />
    );
    const input = await screen.findByLabelText('新阶段名称');
    await userEvent.type(input, '尾声');
    await userEvent.click(screen.getByRole('button', { name: '新增阶段' }));

    await waitFor(() =>
      expect(client.replaceStages).toHaveBeenCalledWith(workId, arcId, {
        stages: [
          ...arc.stages.map((item) => ({ id: item.id, name: item.name, description: item.description })),
          { name: '尾声', description: '' }
        ]
      })
    );
    unmount();

    const fullArc = { ...arc, stages: [1, 2, 3, 4, 5, 6, 7].map(stage) };
    const fullClient = makeClient({
      listArcs: vi.fn(async () => [fullArc]),
      getArc: vi.fn(async () => ({ arc: fullArc, events: [] }))
    });
    render(<CharacterArcPanel workId={workId} characterId={characterId} client={fullClient} />);
    expect(await screen.findByRole('button', { name: '新增阶段' })).toBeDisabled();
  });

  it('加载失败显示错误且不渲染看板', async () => {
    const client = makeClient({
      listArcs: vi.fn(async () => {
        throw new Error('boom');
      })
    });
    render(<CharacterArcPanel workId={workId} characterId={characterId} client={client} />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: '弧光阶段看板' })).toBeNull();
  });
});
