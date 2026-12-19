import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AiTask } from '@storyforge/contracts';
import type { CharacterClient } from './character-client';
import { CharacterMapAi } from './character-map-ai';

// 硬约束：用 mock client，不连真实后端
const workId = '11111111-1111-4111-8111-111111111111';
const taskId = '22222222-2222-4222-8222-222222222222';
const userId = '33333333-3333-4333-8333-333333333333';

function makeTask(overrides: Partial<AiTask> = {}): AiTask {
  return {
    id: taskId,
    work_id: workId,
    chapter_id: null,
    scope: 'character_map',
    tool: 'character_map_generate',
    agent_id: null,
    input_summary: {},
    base_version: 0,
    status: 'queued',
    event_seq: 0,
    result_revision_set_id: null,
    error: null,
    attempts: 0,
    created_by: userId,
    created_at: '2026-12-19T00:00:00Z',
    updated_at: '2026-12-19T00:00:00Z',
    ...overrides
  };
}

function makeCharacters(count: number): { id: string }[] {
  return Array.from({ length: count }, (_value, index) => ({ id: `character-${index}` }));
}

function makeClient(overrides: Partial<CharacterClient> = {}): CharacterClient {
  return {
    generateCharacterMap: vi.fn(async () => ({ aiTaskId: taskId })),
    getCharacterMapTask: vi.fn(async () => makeTask({ status: 'queued' })),
    ...overrides
  } as unknown as CharacterClient;
}

interface RenderOptions {
  characterCount?: number;
  maxPolls?: number;
  pollIntervalMs?: number;
  retryTask?: (workId: string, taskId: string) => Promise<{ task: AiTask }>;
}

function renderPanel(client: CharacterClient, options: RenderOptions = {}) {
  const onCompleted = vi.fn();
  const retryTask = options.retryTask ?? vi.fn(async () => ({ task: makeTask({ status: 'queued' }) }));
  render(
    <CharacterMapAi
      workId={workId}
      open
      characters={makeCharacters(options.characterCount ?? 3)}
      client={client}
      onClose={() => {}}
      onCompleted={onCompleted}
      retryTask={retryTask}
      pollIntervalMs={options.pollIntervalMs ?? 1}
      maxPolls={options.maxPolls ?? 6}
    />
  );
  return { onCompleted, retryTask };
}

describe('CharacterMapAi · M4-T8 AI 建图', () => {
  it('角色不足 2 个时展示空态并禁用开始', () => {
    renderPanel(makeClient(), { characterCount: 1 });

    expect(screen.getByRole('dialog', { name: 'AI 建图' })).toBeVisible();
    expect(screen.getByText('至少需要 2 个角色才能建图，请先新建角色。')).toBeVisible();
    expect(screen.getByRole('button', { name: '开始建图' })).toBeDisabled();
  });

  it('开始建图后展示进度，成功时刷新版图并提示完成', async () => {
    const getCharacterMapTask = vi.fn(async () => makeTask({ status: 'succeeded' }));
    const client = makeClient({ getCharacterMapTask });
    const { onCompleted } = renderPanel(client);

    await userEvent.click(screen.getByRole('button', { name: '开始建图' }));

    await waitFor(() => expect(client.generateCharacterMap).toHaveBeenCalledWith(workId));
    expect(await screen.findByText(/建图完成，版图已刷新/)).toBeVisible();
    expect(getCharacterMapTask).toHaveBeenCalledWith(workId, taskId);
    expect(onCompleted).toHaveBeenCalledTimes(1);
  });

  it('进行中展示任务状态与等待时长（长耗时轮询不阻塞界面）', async () => {
    const client = makeClient({
      getCharacterMapTask: vi.fn(async () => makeTask({ status: 'running', attempts: 1 }))
    });
    const { unmount } = render(
      <CharacterMapAi
        workId={workId}
        open
        characters={makeCharacters(3)}
        client={client}
        onClose={() => {}}
        onCompleted={vi.fn()}
        retryTask={vi.fn()}
        pollIntervalMs={1000}
        maxPolls={10}
      />
    );

    await userEvent.click(screen.getByRole('button', { name: '开始建图' }));

    const progress = await screen.findByRole('progressbar', { name: '建图进度' });
    expect(progress).toBeVisible();
    expect(await screen.findByText(/正在分析角色并生成关系/)).toBeVisible();
    expect(screen.getByText(/已等待 \d+ 秒/)).toBeVisible();
    // 轮询进行中仍可关闭弹层（转后台继续），说明界面未被长时间任务卡死
    expect(screen.getByRole('button', { name: '后台继续' })).toBeEnabled();
    unmount();
  });

  it('任务失败展示后端原因并可重试，重试成功后刷新版图', async () => {
    const getCharacterMapTask = vi.fn()
      .mockResolvedValueOnce(makeTask({ status: 'failed', error: { message: '模型超时', retryable: true }, attempts: 1 }))
      .mockResolvedValue(makeTask({ status: 'succeeded' }));
    const retryTask = vi.fn(async () => ({ task: makeTask({ status: 'queued' }) }));
    const client = makeClient({ getCharacterMapTask });
    const { onCompleted } = renderPanel(client, { retryTask });

    await userEvent.click(screen.getByRole('button', { name: '开始建图' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('模型超时');
    await userEvent.click(screen.getByRole('button', { name: '重试' }));

    await waitFor(() => expect(retryTask).toHaveBeenCalledWith(workId, taskId));
    expect(await screen.findByText(/建图完成，版图已刷新/)).toBeVisible();
    expect(onCompleted).toHaveBeenCalledTimes(1);
  });

  it('轮询达到上限后提示仍在进行，可手动刷新状态继续', async () => {
    let calls = 0;
    const getCharacterMapTask = vi.fn(async () => {
      calls += 1;
      return calls <= 3 ? makeTask({ status: 'running' }) : makeTask({ status: 'succeeded' });
    });
    const client = makeClient({ getCharacterMapTask });
    const { onCompleted } = renderPanel(client, { maxPolls: 3 });

    await userEvent.click(screen.getByRole('button', { name: '开始建图' }));
    expect(await screen.findByText(/建图仍在进行中/)).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: '刷新状态' }));
    expect(await screen.findByText(/建图完成，版图已刷新/)).toBeVisible();
    expect(onCompleted).toHaveBeenCalledTimes(1);
  });

  it('发起失败给出可读错误且可再次发起（不锁死）', async () => {
    const generateCharacterMap = vi.fn()
      .mockRejectedValueOnce(new Error('Unexpected token < in JSON'))
      .mockResolvedValue({ aiTaskId: taskId });
    const client = makeClient({
      generateCharacterMap,
      getCharacterMapTask: vi.fn(async () => makeTask({ status: 'succeeded' }))
    });
    renderPanel(client);

    await userEvent.click(screen.getByRole('button', { name: '开始建图' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Unexpected token');

    const startButton = screen.getByRole('button', { name: '开始建图' });
    expect(startButton).toBeEnabled();
    await userEvent.click(startButton);
    expect(await screen.findByText(/建图完成，版图已刷新/)).toBeVisible();
    expect(generateCharacterMap).toHaveBeenCalledTimes(2);
  });

  it('后端返回非法结构时展示格式异常提示，不卡死并可刷新状态', async () => {
    const zodLike = Object.assign(new Error('invalid response'), { name: 'ZodError' });
    const getCharacterMapTask = vi.fn()
      .mockRejectedValueOnce(zodLike)
      .mockResolvedValue(makeTask({ status: 'succeeded' }));
    const client = makeClient({ getCharacterMapTask });
    const { onCompleted } = renderPanel(client);

    await userEvent.click(screen.getByRole('button', { name: '开始建图' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('服务返回的数据格式异常，请稍后重试');
    expect(screen.getByRole('button', { name: '刷新状态' })).toBeEnabled();

    await userEvent.click(screen.getByRole('button', { name: '刷新状态' }));
    expect(await screen.findByText(/建图完成，版图已刷新/)).toBeVisible();
    expect(onCompleted).toHaveBeenCalledTimes(1);
  });
});
