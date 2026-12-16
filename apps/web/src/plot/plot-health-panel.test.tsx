import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlotWorkHealthResponse } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { PlotHealthPanel, type HealthClient } from './plot-health-panel';

// W17 T07 树体检面板（剧情强化设计 §4.1）：四条问题、跳转、忽略、关闭与开关降级。

const flagState = vi.hoisted(() => ({ enabled: true }));

vi.mock('../editor/feature-flags', async () => {
  const actual = await vi.importActual<typeof import('../editor/feature-flags')>('../editor/feature-flags');
  return {
    ...actual,
    readFeatureFlag: (key: string) => (key === 'plot.health' ? flagState.enabled : false)
  };
});

const workId = '11111111-1111-4111-8111-111111111111';
const nodeId = '22222222-2222-4222-8222-222222222222';

const response: PlotWorkHealthResponse = {
  work_id: workId,
  tree_id: '33333333-3333-4333-8333-333333333333',
  generated_at: new Date().toISOString(),
  cached: false,
  issues: [
    {
      id: `time_inversion:${nodeId}`,
      type: 'time_inversion',
      severity: 'error',
      node_id: nodeId,
      branch_id: null,
      hint: '线性前置落在第 2 章，却晚于后续的第 1 章'
    },
    {
      id: `isolated_node:${nodeId}`,
      type: 'isolated_node',
      severity: 'warning',
      node_id: nodeId,
      branch_id: null,
      hint: '节点没有任何关联'
    },
    {
      id: `linear_broken:${nodeId}`,
      type: 'linear_broken',
      severity: 'warning',
      node_id: nodeId,
      branch_id: null,
      hint: '与父节点之间缺少线性连线'
    },
    {
      id: `branch_unclosed:${nodeId}:${nodeId}`,
      type: 'branch_unclosed',
      severity: 'info',
      node_id: nodeId,
      branch_id: '44444444-4444-4444-8444-444444444444',
      hint: '分支末端没有汇合回主线'
    }
  ],
  summary: { total: 4, errors: 1, warnings: 2, infos: 1 }
};

function makeClient(
  workHealth: ReturnType<typeof vi.fn> = vi.fn(async () => response)
): { client: HealthClient; workHealth: ReturnType<typeof vi.fn> } {
  return { client: { workHealth } as unknown as HealthClient, workHealth };
}

describe('PlotHealthPanel', () => {
  beforeEach(() => {
    flagState.enabled = true;
    localStorage.clear();
  });

  it('列出四条问题与汇总，并标注缓存来源', async () => {
    const { client, workHealth } = makeClient(vi.fn(async () => ({ ...response, cached: true })));
    render(<PlotHealthPanel workId={workId} client={client} />);

    expect(await screen.findByText(/共 4 个问题（错误 1 \/ 警告 2 \/ 提示 1）/)).toBeInTheDocument();
    expect(screen.getByText(/5 分钟缓存/)).toBeInTheDocument();
    expect(workHealth).toHaveBeenCalledWith(workId, false);
    for (const label of ['时间倒挂', '孤立节点', '线性断链', '分支未闭合']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });

  it('点击「定位」回传问题节点 id', async () => {
    const { client } = makeClient();
    const onFocusNode = vi.fn();
    render(<PlotHealthPanel workId={workId} client={client} onFocusNode={onFocusNode} />);
    const buttons = await screen.findAllByRole('button', { name: '定位' });
    await userEvent.click(buttons[0]!);
    expect(onFocusNode).toHaveBeenCalledWith(nodeId);
  });

  it('500 条问题可完整渲染并可定位（T09 前端烟测）', async () => {
    const types = ['isolated_node', 'linear_broken', 'time_inversion', 'branch_unclosed'] as const;
    const issues = Array.from({ length: 500 }, (_, index) => {
      const type = types[index % types.length]!;
      return {
        id: `${type}:${index}`,
        type,
        severity: 'warning' as const,
        node_id: nodeId,
        branch_id: null,
        hint: `问题 ${index}`
      };
    });
    const large: PlotWorkHealthResponse = {
      ...response,
      issues,
      summary: { total: 500, errors: 0, warnings: 500, infos: 0 }
    };
    const onFocusNode = vi.fn();
    render(<PlotHealthPanel workId={workId} client={makeClient(vi.fn(async () => large)).client} onFocusNode={onFocusNode} />);

    expect(await screen.findByText(/共 500 个问题（错误 0 \/ 警告 500 \/ 提示 0）/)).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(500);
    await userEvent.click(screen.getAllByRole('button', { name: '定位' })[0]!);
    expect(onFocusNode).toHaveBeenCalledWith(nodeId);
  });

  it('忽略后隐藏并写入本机清单，可恢复全部', async () => {
    const { client } = makeClient();
    render(<PlotHealthPanel workId={workId} client={client} />);

    await screen.findByText(/共 4 个问题/);
    const ignoreButtons = screen.getAllByRole('button', { name: /^忽略/ });
    await userEvent.click(ignoreButtons[0]!);

    expect(screen.queryByText('时间倒挂')).toBeNull();
    expect(screen.getByText(/已忽略 1 条/)).toBeInTheDocument();
    expect(localStorage.getItem(`plot.health.ignored:${workId}`)).toContain('time_inversion');

    await userEvent.click(screen.getByRole('button', { name: '恢复全部' }));
    expect(screen.getByText('时间倒挂')).toBeInTheDocument();
  });

  it('刷新时绕过 5 分钟缓存', async () => {
    const { client, workHealth } = makeClient();
    render(<PlotHealthPanel workId={workId} client={client} />);
    await screen.findByText(/共 4 个问题/);
    await userEvent.click(screen.getByRole('button', { name: '刷新' }));
    expect(workHealth).toHaveBeenLastCalledWith(workId, true);
  });

  it('关闭回调优先；无回调时折叠并可重新打开', async () => {
    const { client } = makeClient();
    const onClose = vi.fn();
    const { unmount } = render(<PlotHealthPanel workId={workId} client={client} onClose={onClose} />);
    await screen.findByText(/共 4 个问题/);
    await userEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();

    render(<PlotHealthPanel workId={workId} client={client} />);
    await screen.findByText(/共 4 个问题/);
    await userEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.getByText(/体检已关闭/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '重新打开体检' }));
    expect(await screen.findByText(/共 4 个问题/)).toBeInTheDocument();
  });

  it('plot.health 关闭时不渲染且不请求', () => {
    flagState.enabled = false;
    const { client, workHealth } = makeClient();
    render(<PlotHealthPanel workId={workId} client={client} />);
    expect(screen.queryByLabelText('剧情体检')).toBeNull();
    expect(workHealth).not.toHaveBeenCalled();
  });

  it('后端 PLOT_NODE_HEALTH_DISABLED 时优雅降级隐藏面板', async () => {
    const workHealth = vi.fn(async () => {
      throw new ApiError(404, 'PLOT_NODE_HEALTH_DISABLED', '剧情树体检功能未开启', {}, 'req-1');
    });
    const { client } = makeClient(workHealth);
    render(<PlotHealthPanel workId={workId} client={client} />);
    await waitFor(() => expect(screen.queryByLabelText('剧情体检')).toBeNull());
  });
});
