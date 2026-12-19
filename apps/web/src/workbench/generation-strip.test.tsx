// ============================================================================
// M3c-13 A-4 · 生成态条带测试
// 依据：docs/04-功能交付档案/M3c-13-右侧面板强化/README.md §二（补充切片）
//
// 覆盖：生成中一行条带（任务名/已用时长/进度）、5 秒后追加「仍在生成」、
//       失败红色角标与展开错误、完成后确认条（查看结果 / 忽略）、生成面板可见时让位、
//       拉取失败静默降级。
// ============================================================================

import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { AiTask } from '@storyforge/contracts';
import { GenerationStrip } from './generation-strip';

const listAiTasks = vi.fn() as Mock;
const subscribeTaskEvents = vi.fn() as Mock;

vi.mock('../ai/ai-client', () => ({
  listAiTasks: (...args: unknown[]) => listAiTasks(...args),
  subscribeTaskEvents: (...args: unknown[]) => subscribeTaskEvents(...args)
}));

const WORK_ID = '11111111-1111-4111-8111-111111111111';
const CHAPTER_ID = '22222222-2222-4222-8222-222222222222';

function task(overrides: Partial<AiTask> = {}): AiTask {
  const now = new Date().toISOString();
  return {
    id: '33333333-3333-4333-8333-333333333333',
    work_id: WORK_ID,
    chapter_id: CHAPTER_ID,
    scope: 'chapter',
    tool: 'continue',
    agent_id: null,
    input_summary: {},
    base_version: 0,
    status: 'running',
    event_seq: 1,
    result_revision_set_id: null,
    error: null,
    attempts: 1,
    created_by: '44444444-4444-4444-8444-444444444444',
    created_at: now,
    updated_at: now,
    ...overrides
  };
}

function renderStrip(props: {
  activePanel?: 'recommend' | 'ai' | 'pending' | 'knowledge' | 'role';
} = {}) {
  const onOpenPanel = vi.fn();
  const view = render(
    <GenerationStrip
      workId={WORK_ID}
      chapterId={CHAPTER_ID}
      activePanel={props.activePanel ?? 'recommend'}
      onOpenPanel={onOpenPanel}
    />
  );
  return { ...view, onOpenPanel };
}

/** 取出条带当前订阅的回调，模拟服务端 SSE 事件 */
function emit(event: { seq: number; type: string; payload: Record<string, unknown> }): void {
  const call = subscribeTaskEvents.mock.calls.at(-1) as
    | [string, string, { onEvent: (frame: unknown) => void }]
    | undefined;
  act(() => {
    call?.[2].onEvent(event);
  });
}

describe('GenerationStrip', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    subscribeTaskEvents.mockReturnValue({ close: vi.fn() });
    listAiTasks.mockResolvedValue({ tasks: [], total: 0, page: 1, page_size: 5 });
  });

  it('无活跃任务时不渲染条带', async () => {
    const { container } = renderStrip();
    await waitFor(() => expect(listAiTasks).toHaveBeenCalledTimes(1));
    expect(container.querySelector('[data-testid="generation-strip"]')).toBeNull();
  });

  it('生成中压成一行：任务名、已用时长与订阅同一任务事件', async () => {
    listAiTasks.mockResolvedValue({ tasks: [task()], total: 1, page: 1, page_size: 5 });
    renderStrip();
    const strip = await screen.findByTestId('generation-strip');
    expect(strip).toHaveTextContent('生成中');
    expect(strip).toHaveTextContent('续写');
    expect(strip).toHaveTextContent('0 秒');
    expect(subscribeTaskEvents).toHaveBeenCalledWith(WORK_ID, task().id, expect.anything());
  });

  it('进度事件更新条带百分比', async () => {
    listAiTasks.mockResolvedValue({ tasks: [task()], total: 1, page: 1, page_size: 5 });
    renderStrip();
    await screen.findByTestId('generation-strip');
    emit({ seq: 2, type: 'progress', payload: { progress: 42 } });
    expect(await screen.findByText(/42%/)).toBeInTheDocument();
  });

  it('超过 5 秒追加「仍在生成」', async () => {
    listAiTasks.mockResolvedValue({
      tasks: [task({ created_at: new Date(Date.now() - 6_000).toISOString() })],
      total: 1,
      page: 1,
      page_size: 5
    });
    renderStrip();
    const strip = await screen.findByTestId('generation-strip');
    expect(strip).toHaveTextContent('仍在生成');
  });

  it('完成后转确认条：查看结果进生成面板，忽略关闭条带', async () => {
    const user = userEvent.setup();
    listAiTasks.mockResolvedValue({ tasks: [task()], total: 1, page: 1, page_size: 5 });
    const { onOpenPanel } = renderStrip();
    await screen.findByTestId('generation-strip');

    emit({ seq: 2, type: 'succeeded', payload: {} });
    const strip = await screen.findByTestId('generation-strip');
    expect(strip).toHaveTextContent('生成完成');

    await user.click(screen.getByRole('button', { name: '查看结果' }));
    expect(onOpenPanel).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '忽略' }));
    await waitFor(() => expect(screen.queryByTestId('generation-strip')).toBeNull());
  });

  it('失败显示红色角标，点击展开错误并可进生成面板重试', async () => {
    const user = userEvent.setup();
    listAiTasks.mockResolvedValue({ tasks: [task()], total: 1, page: 1, page_size: 5 });
    const { onOpenPanel } = renderStrip();
    await screen.findByTestId('generation-strip');

    emit({ seq: 2, type: 'failed', payload: { error: { message: '模型配额不足' } } });
    const strip = await screen.findByTestId('generation-strip');
    expect(strip).toHaveTextContent('生成失败');
    expect(screen.queryByRole('alert')).toBeNull();

    await user.click(screen.getByRole('button', { name: /^生成失败/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('模型配额不足');

    await user.click(screen.getByRole('button', { name: '打开生成面板' }));
    expect(onOpenPanel).toHaveBeenCalledTimes(1);
  });

  it('生成面板可见时不渲染条带也不请求', async () => {
    const { container } = renderStrip({ activePanel: 'ai' });
    expect(container.querySelector('[data-testid="generation-strip"]')).toBeNull();
    expect(listAiTasks).not.toHaveBeenCalled();
  });

  it('任务拉取失败时静默不渲染', async () => {
    listAiTasks.mockRejectedValue(new Error('网络异常'));
    const { container } = renderStrip();
    await waitFor(() => expect(listAiTasks).toHaveBeenCalledTimes(1));
    expect(container.querySelector('[data-testid="generation-strip"]')).toBeNull();
  });
});
