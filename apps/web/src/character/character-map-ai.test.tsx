import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AiTask, CharacterMapTask, CharacterMapTaskSummary } from '@storyforge/contracts';
import type { CharacterClient } from './character-client';
import { CharacterMapAi } from './character-map-ai';

// 硬约束：用 mock client，不连真实后端
const workId = '11111111-1111-4111-8111-111111111111';
const taskId = '22222222-2222-4222-8222-222222222222';
const taskId2 = '44444444-4444-4444-8444-444444444444';
const userId = '33333333-3333-4333-8333-333333333333';

function makeSummary(overrides: Partial<CharacterMapTaskSummary> = {}): CharacterMapTaskSummary {
  return {
    relations_considered: 3,
    relations_created: 3,
    relations_skipped_missing_char: 0,
    relations_skipped_self: 0,
    relations_skipped_dup: 0,
    relations_skipped_unknown_type: 0,
    ...overrides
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
    status: 'queued',
    event_seq: 0,
    result_revision_set_id: null,
    error: null,
    attempts: 0,
    summary: null,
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

  it('开始建图后展示进度，成功时展示新增/跳过统计并刷新版图', async () => {
    const getCharacterMapTask = vi.fn(async () => makeTask({
      status: 'succeeded',
      summary: makeSummary({
        relations_considered: 5,
        relations_created: 3,
        relations_skipped_missing_char: 1,
        relations_skipped_dup: 1
      })
    }));
    const client = makeClient({ getCharacterMapTask });
    const { onCompleted } = renderPanel(client);

    await userEvent.click(screen.getByRole('button', { name: '开始建图' }));

    await waitFor(() => expect(client.generateCharacterMap).toHaveBeenCalledWith(workId));
    expect(await screen.findByText('建图完成：新增 3 条 / 跳过 2 条，版图已刷新。')).toBeVisible();
    expect(getCharacterMapTask).toHaveBeenCalledWith(workId, taskId);
    expect(onCompleted).toHaveBeenCalledTimes(1);
  });

  it('成功但后端没有统计时展示通用完成文案，不显示数量', async () => {
    const client = makeClient({
      getCharacterMapTask: vi.fn(async () => makeTask({ status: 'succeeded', summary: null }))
    });
    renderPanel(client);

    await userEvent.click(screen.getByRole('button', { name: '开始建图' }));

    expect(await screen.findByText(/建图完成，版图已刷新/)).toBeVisible();
    expect(screen.queryByText(/新增 \d+ 条/)).toBeNull();
  });

  it('成功后提供重新建图入口，按次发起新任务并展示新统计', async () => {
    const getCharacterMapTask = vi.fn()
      .mockResolvedValueOnce(makeTask({
        status: 'succeeded',
        summary: makeSummary({ relations_considered: 2, relations_created: 2 })
      }))
      .mockResolvedValue(makeTask({
        id: taskId2,
        status: 'succeeded',
        summary: makeSummary({
          relations_considered: 3,
          relations_created: 1,
          relations_skipped_missing_char: 2
        })
      }));
    const generateCharacterMap = vi.fn()
      .mockResolvedValueOnce({ aiTaskId: taskId })
      .mockResolvedValueOnce({ aiTaskId: taskId2 });
    const client = makeClient({ generateCharacterMap, getCharacterMapTask });
    const { onCompleted } = renderPanel(client);

    await userEvent.click(screen.getByRole('button', { name: '开始建图' }));
    expect(await screen.findByText('建图完成：新增 2 条 / 跳过 0 条，版图已刷新。')).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: '重新建图' }));
    await waitFor(() => expect(generateCharacterMap).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('建图完成：新增 1 条 / 跳过 2 条，版图已刷新。')).toBeVisible();
    expect(getCharacterMapTask).toHaveBeenLastCalledWith(workId, taskId2);
    expect(onCompleted).toHaveBeenCalledTimes(2);
  });

  it('进行中展示任务状态与等待时长（长耗时轮询不阻塞界面）', async () => {
    const client = makeClient({
      getCharacterMapTask: vi.fn(async () => makeTask({ status: 'running', attempts: 1, summary: makeSummary() }))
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
    // 进行中不展示成功统计
    expect(screen.queryByText(/新增 \d+ 条/)).toBeNull();
    // 轮询进行中仍可关闭弹层（转后台继续），说明界面未被长时间任务卡死
    expect(screen.getByRole('button', { name: '后台继续' })).toBeEnabled();
    unmount();
  });

  it('任务失败展示后端原因并可重试，重试成功后刷新版图', async () => {
    const getCharacterMapTask = vi.fn()
      .mockResolvedValueOnce(makeTask({
        status: 'failed',
        error: { message: '模型超时', retryable: true },
        attempts: 1,
        summary: makeSummary()
      }))
      .mockResolvedValue(makeTask({ status: 'succeeded' }));
    const retryTask = vi.fn(async () => ({ task: makeTask({ status: 'queued' }) }));
    const client = makeClient({ getCharacterMapTask });
    const { onCompleted } = renderPanel(client, { retryTask });

    await userEvent.click(screen.getByRole('button', { name: '开始建图' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('模型超时');
    // 失败不展示成功统计
    expect(screen.queryByText(/新增 \d+ 条/)).toBeNull();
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

  // 批次 5 T5.1：建图统计的可选观测字段（type_fallbacks / input_truncated）
  it('成功统计含类型回退时展示回退边数与原始类型样本', async () => {
    const client = makeClient({
      getCharacterMapTask: vi.fn(async () => makeTask({
        status: 'succeeded',
        summary: makeSummary({
          relations_created: 2,
          type_fallbacks: { count: 2, samples: ['莫须有', '另一个未知'] }
        })
      }))
    });
    renderPanel(client);

    await userEvent.click(screen.getByRole('button', { name: '开始建图' }));

    expect(await screen.findByText(/有 2 条关系的原始类型无法识别/)).toBeVisible();
    expect(screen.getByText(/原始类型：莫须有、另一个未知/)).toBeVisible();
    // 既有完成文案与统计不受新增字段影响
    expect(screen.getByText('建图完成：新增 2 条 / 跳过 0 条，版图已刷新。')).toBeVisible();
  });

  it('原始类型样本按契约上限最多展示 5 个', async () => {
    const client = makeClient({
      getCharacterMapTask: vi.fn(async () => makeTask({
        status: 'succeeded',
        summary: makeSummary({
          type_fallbacks: { count: 5, samples: ['甲型', '乙型', '丙型', '丁型', '戊型'] }
        })
      }))
    });
    renderPanel(client);

    await userEvent.click(screen.getByRole('button', { name: '开始建图' }));

    expect(await screen.findByText(/有 5 条关系的原始类型无法识别/)).toBeVisible();
    expect(screen.getByText(/原始类型：甲型、乙型、丙型、丁型、戊型/)).toBeVisible();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
  });

  it('输入被截断时展示截断提示', async () => {
    const client = makeClient({
      getCharacterMapTask: vi.fn(async () => makeTask({
        status: 'succeeded',
        summary: makeSummary({ input_truncated: true })
      }))
    });
    renderPanel(client);

    await userEvent.click(screen.getByRole('button', { name: '开始建图' }));

    expect(await screen.findByText(/输入已截断，仅部分角色参与生成/)).toBeVisible();
    expect(screen.queryByText(/原始类型无法识别/)).toBeNull();
  });

  it('没有 type_fallbacks / input_truncated 时不渲染补充说明，旧事件展示不变', async () => {
    const client = makeClient({
      getCharacterMapTask: vi.fn(async () => makeTask({
        status: 'succeeded',
        summary: makeSummary({ relations_considered: 2, relations_created: 2 })
      }))
    });
    renderPanel(client);

    await userEvent.click(screen.getByRole('button', { name: '开始建图' }));

    expect(await screen.findByText('建图完成：新增 2 条 / 跳过 0 条，版图已刷新。')).toBeVisible();
    expect(screen.queryByRole('list', { name: '建图补充说明' })).toBeNull();
    expect(screen.queryByText(/原始类型无法识别/)).toBeNull();
    expect(screen.queryByText(/输入已截断/)).toBeNull();
  });
});
