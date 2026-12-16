import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlotNode } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { PlotNodeDraft } from './plot-node-draft';
import type { NodeDraftClient } from './plot-draft-client';

// W17 T08 节点「起草本章」：开关关闭不渲染、成功展示任务、无上下文禁用、404 优雅降级。

const flagState = vi.hoisted(() => ({ enabled: true }));

vi.mock('../editor/feature-flags', async () => {
  const actual = await vi.importActual<typeof import('../editor/feature-flags')>('../editor/feature-flags');
  return {
    ...actual,
    readFeatureFlag: (key: string) => (key === 'plot.nodeDraft' ? flagState.enabled : false)
  };
});

const workId = '11111111-1111-4111-8111-111111111111';
const nodeId = '22222222-2222-4222-8222-222222222222';
const taskId = '33333333-3333-4333-8333-333333333333';

const node = {
  id: nodeId,
  title: '第二章',
  summary: '主角在雨夜抵达旅馆',
  content: ''
} as PlotNode;

function makeClient(
  createNodeDraft: ReturnType<typeof vi.fn> = vi.fn(async () => ({ taskId }))
): { client: NodeDraftClient; createNodeDraft: ReturnType<typeof vi.fn> } {
  return { client: { createNodeDraft } as unknown as NodeDraftClient, createNodeDraft };
}

describe('PlotNodeDraft', () => {
  beforeEach(() => {
    flagState.enabled = true;
  });

  it('plot.nodeDraft 关闭时不渲染', () => {
    flagState.enabled = false;
    const { client } = makeClient();
    const { container } = render(<PlotNodeDraft workId={workId} node={node} client={client} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('点击「起草本章」创建 chapter 任务并展示任务号', async () => {
    const user = userEvent.setup();
    const { client, createNodeDraft } = makeClient();
    render(<PlotNodeDraft workId={workId} node={node} client={client} />);

    await user.click(screen.getByRole('button', { name: '起草本章' }));

    await waitFor(() => expect(createNodeDraft).toHaveBeenCalledWith(workId, nodeId));
    expect(await screen.findByRole('status')).toHaveTextContent('已创建起草任务（33333333）');
    expect(screen.getByRole('status')).toHaveTextContent('在修订集接受或拒绝');
    expect(screen.getByRole('button', { name: '已创建任务' })).toBeDisabled();
  });

  it('节点无概要且正文为空时禁用按钮并提示补充', () => {
    const { client } = makeClient();
    render(
      <PlotNodeDraft
        workId={workId}
        node={{ ...node, summary: null, content: '' } as PlotNode}
        client={client}
      />
    );
    expect(screen.getByRole('button', { name: '起草本章' })).toBeDisabled();
    expect(screen.getByText('请先补充节点概要或正文，再起草本章。')).toBeInTheDocument();
  });

  it('后端未开启（404）时显示可读提示且不抛异常', async () => {
    const user = userEvent.setup();
    const createNodeDraft = vi.fn(async () => {
      throw new ApiError(404, 'PLOT_NODE_DRAFT_DISABLED', '节点起草未开启', undefined, 'req-1');
    });
    render(<PlotNodeDraft workId={workId} node={node} client={{ createNodeDraft }} />);

    await user.click(screen.getByRole('button', { name: '起草本章' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('起草功能尚未启用');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
