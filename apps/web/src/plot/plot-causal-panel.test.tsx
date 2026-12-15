import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlotCausalCheckupResponse } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { PlotCausalPanel, type CausalClient } from './plot-causal-panel';

// M3c-6 T12 因果体检面板（因果链体检设计 §7.4）：分组展示、定位、开关降级。

const flagState = vi.hoisted(() => ({ enabled: true }));

vi.mock('../editor/feature-flags', async () => {
  const actual = await vi.importActual<typeof import('../editor/feature-flags')>('../editor/feature-flags');
  return {
    ...actual,
    readFeatureFlag: (key: string) => (key === 'plot.causal' ? flagState.enabled : false)
  };
});

const workId = '11111111-1111-4111-8111-111111111111';
const nodeId = '22222222-2222-4222-8222-222222222222';
const branchId = '33333333-3333-4333-8333-333333333333';

const response: PlotCausalCheckupResponse = {
  groups: [
    {
      branch_id: null,
      summary: { total: 1, errors: 1, warnings: 0, infos: 0 },
      issues: [
        {
          code: 'C-01',
          severity: 'error',
          node_id: nodeId,
          link_id: '44444444-4444-4444-8444-444444444444',
          branch_id: null,
          message: '因果环：A → B 构成环路'
        }
      ]
    },
    {
      branch_id: branchId,
      summary: { total: 1, errors: 0, warnings: 1, infos: 0 },
      issues: [
        {
          code: 'C-04',
          severity: 'warning',
          node_id: nodeId,
          link_id: null,
          branch_id: branchId,
          message: '因未落笔：A 还没有正文',
          inferred: true
        }
      ]
    }
  ],
  summary: { total: 2, errors: 1, warnings: 1, infos: 0 }
};

function makeClient(
  checkup: ReturnType<typeof vi.fn> = vi.fn(async () => response)
): { client: CausalClient; checkup: ReturnType<typeof vi.fn> } {
  return { client: { causalCheckup: checkup } as unknown as CausalClient, checkup };
}

describe('PlotCausalPanel', () => {
  beforeEach(() => {
    flagState.enabled = true;
  });

  it('按分支分组展示问题、汇总与「按正文推断」标记', async () => {
    const { client, checkup } = makeClient();
    render(
      <PlotCausalPanel
        workId={workId}
        client={client}
        branches={[{ id: branchId, name: '支线甲' }]}
      />
    );

    expect(await screen.findByText(/共 2 个问题/)).toBeInTheDocument();
    expect(checkup).toHaveBeenCalledWith(workId, undefined);
    expect(screen.getByRole('region', { name: '因果问题 主线' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '因果问题 支线甲' })).toBeInTheDocument();
    expect(screen.getByText('因果环：A → B 构成环路')).toBeInTheDocument();
    expect(screen.getByText('按正文推断')).toBeInTheDocument();
    expect(screen.getByText('因果环')).toBeInTheDocument();
    expect(screen.getByText('因未落笔')).toBeInTheDocument();
  });

  it('点击「定位」回传问题节点 id', async () => {
    const { client } = makeClient();
    const onFocusNode = vi.fn();
    render(<PlotCausalPanel workId={workId} client={client} onFocusNode={onFocusNode} />);
    const buttons = await screen.findAllByRole('button', { name: '定位' });
    await userEvent.click(buttons[0]!);
    expect(onFocusNode).toHaveBeenCalledWith(nodeId);
  });

  it('指定分支时透传 branchId', async () => {
    const { client, checkup } = makeClient();
    render(<PlotCausalPanel workId={workId} client={client} branchId={branchId} />);
    await screen.findByText(/共 2 个问题/);
    expect(checkup).toHaveBeenCalledWith(workId, branchId);
  });

  it('plot.causal 关闭时不渲染', () => {
    flagState.enabled = false;
    const { client, checkup } = makeClient();
    render(<PlotCausalPanel workId={workId} client={client} />);
    expect(screen.queryByLabelText('因果体检')).toBeNull();
    expect(checkup).not.toHaveBeenCalled();
  });

  it('后端 PLOT_CAUSAL_DISABLED 时优雅降级隐藏面板', async () => {
    const checkup = vi.fn(async () => {
      throw new ApiError(404, 'PLOT_CAUSAL_DISABLED', '因果链体检功能未开启', {}, 'req-1');
    });
    const { client } = makeClient(checkup);
    render(<PlotCausalPanel workId={workId} client={client} />);
    await waitFor(() => expect(screen.queryByLabelText('因果体检')).toBeNull());
  });
});
