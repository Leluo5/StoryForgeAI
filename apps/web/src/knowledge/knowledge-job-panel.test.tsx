// ============================================================================
// 接口契约 §5.7.2 / §5.7.4 / §5.7.5 库务任务面板测试（步 4 前端）
//
// 覆盖：
//   - 运行中进度（progress + SSE progress 事件）
//   - 结果渲染（type_detect / structure / auto_tag / link_suggest / consistency_check）
//   - apply 字段勾选与 tag_mode（含取消字段后只提交剩余字段）
//   - dismiss 二次确认
//   - 已消费只读（accept / dismiss 与时间）
//   - 失败展示 error 与 409 / 422 业务子码可读提示
//   - 创建任务（范围 work_id + 单条 entry_id）
// ============================================================================

import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type {
  KnowledgeJob,
  KnowledgeJobConsumeResponse
} from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { KnowledgeJobPanel, type KnowledgeJobPanelProps } from './knowledge-job-panel';
import { kindLabelOf } from './knowledge-job-view';

const listJobs = vi.fn() as Mock;
const getJob = vi.fn() as Mock;
const subscribeJobEvents = vi.fn() as Mock;
const createAgentJob = vi.fn() as Mock;
const applyAgentJob = vi.fn() as Mock;
const dismissAgentJob = vi.fn() as Mock;
const fetchSettings = vi.fn() as Mock;
const updateSettings = vi.fn() as Mock;

vi.mock('./knowledge-client', () => ({
  knowledgeClient: {
    listJobs: (...args: unknown[]) => listJobs(...args),
    getJob: (...args: unknown[]) => getJob(...args),
    subscribeJobEvents: (...args: unknown[]) => subscribeJobEvents(...args),
    createAgentJob: (...args: unknown[]) => createAgentJob(...args),
    applyAgentJob: (...args: unknown[]) => applyAgentJob(...args),
    dismissAgentJob: (...args: unknown[]) => dismissAgentJob(...args),
    fetchSettings: (...args: unknown[]) => fetchSettings(...args),
    updateSettings: (...args: unknown[]) => updateSettings(...args)
  }
}));

const NOW = '2026-12-20T10:00:00.000Z';
const CONSUMED_AT = '2026-12-20T11:00:00.000Z';

function jobFixture(overrides: Partial<KnowledgeJob> = {}): KnowledgeJob {
  return {
    id: 'job-1',
    kind: 'kb.auto_tag',
    status: 'succeeded',
    library_scope: 'global',
    agent_id: 'agent-0001',
    consumed_at: null,
    consume_action: null,
    progress: { stage: 'kb.auto_tag', processed: 1, total: 1, percent: 100 },
    result: { suggestions: [{ name: '世界观', confidence: 0.9 }], new_tag_candidates: [] },
    error: null,
    created_at: NOW,
    finished_at: NOW,
    entry_id: 'e1',
    ...overrides
  };
}

function consumeResponse(
  action: 'accept' | 'dismiss',
  applied: KnowledgeJobConsumeResponse['applied'] = []
): KnowledgeJobConsumeResponse {
  return { job_id: 'job-1', consume_action: action, consumed_at: CONSUMED_AT, applied };
}

function apiFailure(status: number, subcode: string): ApiError {
  return new ApiError(status, 'BAD_REQUEST', '服务端拒绝', { subcode }, '');
}

function renderPanel(props: Partial<KnowledgeJobPanelProps> = {}) {
  return render(
    <KnowledgeJobPanel
      scope={props.scope ?? 'global'}
      {...(props.workId !== undefined ? { workId: props.workId } : {})}
      entryIds={props.entryIds ?? ['e1']}
      {...(props.entryTitles !== undefined ? { entryTitles: props.entryTitles } : {})}
      {...(props.onChanged !== undefined ? { onChanged: props.onChanged } : {})}
    />
  );
}

/** 打开列表中的唯一任务（列表 → 详情） */
async function openJob(job: KnowledgeJob, props: Partial<KnowledgeJobPanelProps> = {}): Promise<void> {
  listJobs.mockResolvedValue({ items: [job], total: 1, next_cursor: null });
  getJob.mockResolvedValue(job);
  const user = userEvent.setup();
  renderPanel(props);
  await user.click(await screen.findByRole('button', { name: `查看任务 ${kindLabelOf(job.kind)}` }));
  await screen.findByLabelText('库务任务详情');
}

beforeEach(() => {
  vi.clearAllMocks();
  subscribeJobEvents.mockReturnValue({ close: vi.fn(), getState: () => 'open' });
  dismissAgentJob.mockResolvedValue(consumeResponse('dismiss'));
  applyAgentJob.mockResolvedValue(consumeResponse('accept', [{ entry_id: 'e1', fields: ['tags'] }]));
  fetchSettings.mockResolvedValue({ trust_auto_tag: false });
  updateSettings.mockImplementation(async (input: { trust_auto_tag: boolean }) => ({ trust_auto_tag: input.trust_auto_tag }));
});

describe('KnowledgeJobPanel · 列表与创建', () => {
  it('创建任务按当前范围带 work_id，单条用 entry_id', async () => {
    listJobs.mockResolvedValue({ items: [], total: 0, next_cursor: null });
    createAgentJob.mockResolvedValue({ job_id: 'job-9', status: 'queued', agent_id: 'agent-0001', progress: { done: 0, total: 1 } });
    getJob.mockResolvedValue(jobFixture({ id: 'job-9', status: 'queued', result: {} }));
    const user = userEvent.setup();
    renderPanel({ scope: 'work', workId: '11111111-1111-4111-8111-111111111111' });

    expect(await screen.findByTestId('kb-job-create-scope')).toHaveTextContent('范围：当前作品库');
    await user.selectOptions(screen.getByLabelText('库务工具'), 'kb.type_detect');
    await user.click(screen.getByRole('button', { name: '创建任务' }));

    await waitFor(() => {
      expect(createAgentJob).toHaveBeenCalledWith({
        kind: 'kb.type_detect',
        entry_id: 'e1',
        work_id: '11111111-1111-4111-8111-111111111111'
      });
    });
    // 创建成功后进入详情
    expect(await screen.findByLabelText('库务任务详情')).toBeInTheDocument();
  });

  it('未带条目时禁用创建并提示先选中条目', async () => {
    listJobs.mockResolvedValue({ items: [], total: 0, next_cursor: null });
    renderPanel({ entryIds: [] });
    expect(await screen.findByText('先在列表选中条目或勾选条目，再创建库务任务。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '创建任务' })).toBeDisabled();
  });
});

describe('KnowledgeJobPanel · 进度', () => {
  it('运行中展示进度，SSE progress 事件更新进度条', async () => {
    const running = jobFixture({
      status: 'running',
      result: {},
      progress: { stage: 'kb.auto_tag', processed: 1, total: 4, percent: 25 }
    });
    await openJob(running);

    const bar = await screen.findByRole('progressbar', { name: '任务进度' });
    expect(bar).toHaveAttribute('aria-valuenow', '25');
    expect(bar.querySelector('.kb-job__progress-fill')).toHaveStyle({ transform: 'scaleX(0.25)' });
    expect(screen.getByText('1/4 · 25% · kb.auto_tag')).toBeInTheDocument();
    expect(subscribeJobEvents).toHaveBeenCalledWith('job-1', expect.objectContaining({ onEvent: expect.any(Function) }));

    const options = subscribeJobEvents.mock.calls[0]?.[1] as { onEvent: (event: unknown) => void };
    act(() => {
      options.onEvent({
        seq: 2,
        type: 'progress',
        job_id: 'job-1',
        progress: { stage: 'kb.auto_tag', processed: 3, total: 4, percent: 75 },
        at: NOW
      });
    });

    await waitFor(() => {
      expect(screen.getByRole('progressbar', { name: '任务进度' })).toHaveAttribute('aria-valuenow', '75');
    });
    expect(screen.getByText('3/4 · 75% · kb.auto_tag')).toBeInTheDocument();
  });

  it('SSE 按事件推进：queued → running → progress 状态与进度即时更新', async () => {
    const queued = jobFixture({
      status: 'queued',
      result: {},
      progress: { stage: 'kb.auto_tag', processed: 0, total: 2, percent: 0 }
    });
    await openJob(queued);
    expect(await screen.findByText('排队中')).toBeInTheDocument();

    const options = subscribeJobEvents.mock.calls[0]?.[1] as { onEvent: (event: unknown) => void };
    act(() => {
      options.onEvent({ seq: 2, type: 'running', job_id: 'job-1', at: NOW });
    });
    await waitFor(() => {
      expect(screen.getByText('执行中')).toBeInTheDocument();
    });

    act(() => {
      options.onEvent({
        seq: 3,
        type: 'progress',
        job_id: 'job-1',
        progress: { stage: 'kb.auto_tag', processed: 1, total: 2, percent: 50 },
        at: NOW
      });
    });
    await waitFor(() => {
      expect(screen.getByRole('progressbar', { name: '任务进度' })).toHaveAttribute('aria-valuenow', '50');
    });
    expect(screen.getByText('1/2 · 50% · kb.auto_tag')).toBeInTheDocument();
  });

  it('running → succeeded：终态事件后直接在详情落位结果，无需退出重进', async () => {
    const running = jobFixture({
      status: 'running',
      result: {},
      progress: { stage: 'kb.auto_tag', processed: 0, total: 1, percent: 0 }
    });
    await openJob(running);
    const stream = subscribeJobEvents.mock.results[0]?.value as { close: Mock };

    // 终态事件后回拉详情：result 落位
    getJob.mockResolvedValue(
      jobFixture({ status: 'succeeded', progress: { stage: 'kb.auto_tag', processed: 1, total: 1, percent: 100 } })
    );
    const options = subscribeJobEvents.mock.calls[0]?.[1] as { onEvent: (event: unknown) => void };
    act(() => {
      options.onEvent({ seq: 4, type: 'succeeded', job_id: 'job-1', payload: { result: {} }, at: NOW });
    });

    // 仍停留在详情视图（未返回列表），结果与已完成徽标就位
    expect(await screen.findByText('世界观')).toBeInTheDocument();
    expect(screen.getByTestId('job-result')).toBeInTheDocument();
    expect(screen.getByLabelText('库务任务详情')).toBeInTheDocument();
    expect(screen.getByText('已完成')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar', { name: '任务进度' })).not.toBeInTheDocument();
    expect(getJob).toHaveBeenCalledTimes(2);
    await waitFor(() => {
      expect(stream.close).toHaveBeenCalled();
    });
  });
});

describe('KnowledgeJobPanel · 结果渲染（各 kind）', () => {
  it('type_detect：类型、置信度、理由与备选', async () => {
    await openJob(
      jobFixture({
        kind: 'kb.type_detect',
        result: {
          type: 'character',
          confidence: 0.82,
          reason: '出现人物档案',
          alternatives: [{ type: 'setting', score: 0.4 }]
        }
      })
    );
    expect(await screen.findByText('角色档案')).toBeInTheDocument();
    expect(screen.getByText('置信度 82%')).toBeInTheDocument();
    expect(screen.getByText('出现人物档案')).toBeInTheDocument();
    expect(screen.getByText(/备选：设定集 40%/)).toBeInTheDocument();
  });

  it('structure：类型、结构化草案与 warnings', async () => {
    await openJob(
      jobFixture({
        kind: 'kb.structure',
        result: {
          type: 'character',
          structured: { name: '林砚', age: 27 },
          warnings: ['缺少阵营字段']
        }
      })
    );
    expect(await screen.findByText('结构化类型：')).toBeInTheDocument();
    expect(screen.getByText(/林砚/)).toBeInTheDocument();
    expect(screen.getByText('⚠ 缺少阵营字段')).toBeInTheDocument();
  });
  it('auto_tag：建议标签 chips 与新标签候选', async () => {
    await openJob(
      jobFixture({
        kind: 'kb.auto_tag',
        result: {
          suggestions: [{ name: '世界观', confidence: 0.9 }],
          new_tag_candidates: [{ name: '伏笔' }]
        }
      })
    );
    expect(await screen.findByText('世界观')).toBeInTheDocument();
    expect(screen.getByText('新标签候选：伏笔')).toBeInTheDocument();
  });

  it('link_suggest：目标条目、关系与相似度', async () => {
    await openJob(
      jobFixture({
        kind: 'kb.link_suggest',
        result: {
          links: [
            {
              target_entry_id: '22222222-2222-4222-8222-222222222222',
              relation: 'related',
              score: 0.66,
              reason: '文本相似度 0.66'
            }
          ]
        }
      })
    );
    expect(await screen.findByText(/related/)).toBeInTheDocument();
    expect(screen.getByText('相似度 66%')).toBeInTheDocument();
    expect(screen.getByText('文本相似度 0.66')).toBeInTheDocument();
  });

  it('consistency_check：findings 按级别渲染，apply 置灰并说明不可应用', async () => {
    await openJob(
      jobFixture({
        kind: 'kb.consistency_check',
        result: {
          findings: [
            { level: 'P1', entry_id: 'e1', message: '条目缺少结构化数据', evidence: 'entry_type=character' },
            { level: 'P2', message: '标题重复' }
          ]
        }
      })
    );
    expect(await screen.findByText('条目缺少结构化数据')).toBeInTheDocument();
    expect(screen.getByText('P1')).toBeInTheDocument();
    expect(screen.getByTestId('kb-job-not-applicable')).toHaveTextContent('不支持应用');
    expect(screen.getByRole('button', { name: '应用选中字段' })).toBeDisabled();
  });

  it('批量结果按 result.items 平铺，并展示 result.meta 执行 Agent 与 Context 注入痕迹', async () => {
    await openJob(
      jobFixture({
        kind: 'kb.auto_tag',
        result: {
          items: [
            { entry_id: 'e1', suggestions: [{ name: '世界观' }], new_tag_candidates: [] },
            { entry_id: 'e2', suggestions: [{ name: '人物' }], new_tag_candidates: [] }
          ],
          meta: {
            agent_id: 'agent-0001',
            agent_source: 'tool',
            entry_count: 2,
            context_entry_ids: ['e3', 'e4'],
            context_truncated: true
          }
        }
      }),
      { entryTitles: { e1: '第一条', e2: '第二条' } }
    );
    expect(await screen.findByText('条目：第一条')).toBeInTheDocument();
    expect(screen.getByText('条目：第二条')).toBeInTheDocument();
    expect(screen.getByTestId('job-result-meta')).toHaveTextContent('来源：工具绑定');
    expect(screen.getByTestId('job-result-meta')).toHaveTextContent('注入参考 2 条');
    expect(screen.getByTestId('job-result-meta')).toHaveTextContent('已截断');
  });
});

describe('KnowledgeJobPanel · apply / dismiss', () => {
  it('apply 提交勾选字段与 tag_mode，成功后转只读并通知父级刷新', async () => {
    const onChanged = vi.fn();
    const job = jobFixture();
    listJobs.mockResolvedValue({ items: [job], total: 1, next_cursor: null });
    getJob.mockResolvedValue(job);
    const user = userEvent.setup();
    renderPanel({ entryTitles: { e1: '第一条' }, onChanged });
    await user.click(await screen.findByRole('button', { name: '查看任务 自动打标' }));

    const tagField = await screen.findByLabelText('应用字段 标签');
    expect(tagField).toBeChecked();
    await user.selectOptions(screen.getByLabelText('标签合并方式'), 'merge_add');
    await user.click(screen.getByRole('button', { name: '应用选中字段' }));

    await waitFor(() => {
      expect(applyAgentJob).toHaveBeenCalledWith('job-1', { fields: ['tags'], tag_mode: 'merge_add' });
    });
    expect(await screen.findByText('已应用：第一条（标签）')).toBeInTheDocument();
    expect(screen.getByTestId('kb-job-consumed')).toHaveTextContent(/已采纳（已应用） · \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    expect(screen.queryByRole('button', { name: '应用选中字段' })).not.toBeInTheDocument();
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it('取消勾选字段后只提交剩余字段（structure 不含 tag_mode）', async () => {
    const job = jobFixture({
      kind: 'kb.structure',
      result: { type: 'character', structured: { name: '林砚' } }
    });
    listJobs.mockResolvedValue({ items: [job], total: 1, next_cursor: null });
    getJob.mockResolvedValue(job);
    applyAgentJob.mockResolvedValue(consumeResponse('accept', [{ entry_id: 'e1', fields: ['structured'] }]));
    const user = userEvent.setup();
    renderPanel();
    await user.click(await screen.findByRole('button', { name: '查看任务 结构化拆分' }));

    await user.click(await screen.findByLabelText('应用字段 类型'));
    await user.click(screen.getByRole('button', { name: '应用选中字段' }));

    await waitFor(() => {
      expect(applyAgentJob).toHaveBeenCalledWith('job-1', { fields: ['structured'] });
    });
  });

  it('dismiss 需二次确认，确认后转只读并显示已驳回', async () => {
    const job = jobFixture();
    listJobs.mockResolvedValue({ items: [job], total: 1, next_cursor: null });
    getJob.mockResolvedValue(job);
    const user = userEvent.setup();
    renderPanel();
    await user.click(await screen.findByRole('button', { name: '查看任务 自动打标' }));

    await user.click(await screen.findByRole('button', { name: '驳回建议' }));
    expect(await screen.findByRole('alertdialog', { name: '确认驳回建议' })).toBeInTheDocument();
    expect(dismissAgentJob).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '确认驳回' }));
    await waitFor(() => {
      expect(dismissAgentJob).toHaveBeenCalledWith('job-1');
    });
    expect(await screen.findByTestId('kb-job-consumed')).toHaveTextContent('已驳回');
    expect(screen.queryByRole('button', { name: '应用选中字段' })).not.toBeInTheDocument();
  });

  it('已消费任务只读：显示 accept 与时间，不出现 apply / dismiss', async () => {
    await openJob(
      jobFixture({ consumed_at: CONSUMED_AT, consume_action: 'accept' })
    );
    expect(await screen.findByTestId('kb-job-consumed')).toHaveTextContent(/已采纳（已应用） · \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    expect(screen.queryByRole('button', { name: '应用选中字段' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '驳回建议' })).not.toBeInTheDocument();
  });
});

describe('KnowledgeJobPanel · D-6 信任自动标', () => {
  it('面板顶部提供信任自动标开关（默认 off）', async () => {
    listJobs.mockResolvedValue({ items: [], total: 0, next_cursor: null });
    renderPanel();
    const toggle = await screen.findByRole('switch', { name: '信任自动标' });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(fetchSettings).toHaveBeenCalledTimes(1);
    expect(screen.getByText('任务成功后自动应用标签建议（只补空标签，不覆盖已有）')).toBeInTheDocument();
  });

  it('applied：展示自动补齐条数，已消费按只读展示且不出现 apply 入口', async () => {
    await openJob(
      jobFixture({
        consumed_at: CONSUMED_AT,
        consume_action: 'accept',
        result: {
          suggestions: [{ name: '世界观', confidence: 0.9 }],
          new_tag_candidates: [],
          meta: {
            auto_apply: {
              status: 'applied',
              tag_mode: 'merge_empty_only',
              applied_count: 2,
              entry_ids: ['e1', 'e2']
            }
          }
        }
      })
    );
    const auto = await screen.findByTestId('kb-job-auto-apply');
    expect(auto).toHaveTextContent('已自动应用标签建议：本次为 2 个条目补齐空标签（只补空，不覆盖已有）。');
    expect(screen.getByTestId('kb-job-consumed')).toHaveTextContent(/已采纳（已自动应用） · \d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
    expect(screen.queryByRole('button', { name: '应用选中字段' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '人工应用标签' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '驳回建议' })).not.toBeInTheDocument();
  });

  it('failed：展示自动应用错误，并提供人工 apply 入口（tags + merge_empty_only）', async () => {
    const job = jobFixture({
      result: {
        suggestions: [{ name: '世界观', confidence: 0.9 }],
        new_tag_candidates: [],
        meta: {
          auto_apply: {
            status: 'failed',
            tag_mode: 'merge_empty_only',
            applied_count: 0,
            entry_ids: ['e1'],
            error: '标签写入失败'
          }
        }
      }
    });
    listJobs.mockResolvedValue({ items: [job], total: 1, next_cursor: null });
    getJob.mockResolvedValue(job);
    const user = userEvent.setup();
    renderPanel();
    await user.click(await screen.findByRole('button', { name: '查看任务 自动打标' }));

    expect(await screen.findByTestId('kb-job-auto-apply')).toHaveTextContent('自动应用标签失败：标签写入失败');
    await user.click(screen.getByRole('button', { name: '人工应用标签' }));
    await waitFor(() => {
      expect(applyAgentJob).toHaveBeenCalledWith('job-1', { fields: ['tags'], tag_mode: 'merge_empty_only' });
    });
    expect(await screen.findByTestId('kb-job-consumed')).toHaveTextContent('已采纳（已应用）');
    expect(screen.queryByRole('button', { name: '人工应用标签' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '应用选中字段' })).not.toBeInTheDocument();
  });

  it('failed 但任务已消费：只读展示，不重复提供人工 apply', async () => {
    await openJob(
      jobFixture({
        consumed_at: CONSUMED_AT,
        consume_action: 'accept',
        result: {
          suggestions: [],
          new_tag_candidates: [],
          meta: {
            auto_apply: {
              status: 'failed',
              tag_mode: 'merge_empty_only',
              applied_count: 0,
              entry_ids: ['e1'],
              error: '标签写入失败'
            }
          }
        }
      })
    );
    expect(await screen.findByTestId('kb-job-auto-apply')).toHaveTextContent('自动应用标签失败：标签写入失败');
    expect(screen.getByTestId('kb-job-consumed')).toHaveTextContent('已采纳（已应用）');
    expect(screen.queryByRole('button', { name: '人工应用标签' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '应用选中字段' })).not.toBeInTheDocument();
  });
});

describe('KnowledgeJobPanel · 失败与错误子码', () => {
  it('失败任务展示 error.message 与错误码，且不出现消费入口', async () => {
    await openJob(
      jobFixture({
        status: 'failed',
        result: {},
        error: { code: 'KNOWLEDGE_ENTRY_NOT_FOUND', message: '知识条目不存在：e1' }
      })
    );
    const error = await screen.findByTestId('kb-job-error');
    expect(error).toHaveTextContent('执行失败：知识条目不存在：e1');
    expect(error).toHaveTextContent('错误码：KNOWLEDGE_ENTRY_NOT_FOUND');
    expect(screen.queryByRole('button', { name: '应用选中字段' })).not.toBeInTheDocument();
  });

  it('apply 返回 409 ALREADY_CONSUMED 时转可读提示', async () => {
    const job = jobFixture();
    listJobs.mockResolvedValue({ items: [job], total: 1, next_cursor: null });
    getJob.mockResolvedValue(job);
    applyAgentJob.mockRejectedValue(apiFailure(409, 'ALREADY_CONSUMED'));
    const user = userEvent.setup();
    renderPanel();
    await user.click(await screen.findByRole('button', { name: '查看任务 自动打标' }));
    await user.click(await screen.findByRole('button', { name: '应用选中字段' }));

    expect(await screen.findByText('该任务已被处理（已应用或已驳回），已刷新为只读状态。')).toBeInTheDocument();
  });

  it('创建返回 409 TOOL_DISABLED / 422 BATCH_LIMIT_EXCEEDED 时转可读提示', async () => {
    listJobs.mockResolvedValue({ items: [], total: 0, next_cursor: null });
    createAgentJob.mockRejectedValueOnce(apiFailure(409, 'TOOL_DISABLED'));
    const user = userEvent.setup();
    renderPanel();
    await user.click(await screen.findByRole('button', { name: '创建任务' }));
    expect(
      await screen.findByText('该库务工具已停用，请先在「Agent 管理 · 知识库工具」中启用。')
    ).toBeInTheDocument();

    createAgentJob.mockRejectedValueOnce(apiFailure(422, 'BATCH_LIMIT_EXCEEDED'));
    await user.click(screen.getByRole('button', { name: '创建任务' }));
    expect(
      await screen.findByText('所选条目数超过该工具的单次上限，请减少条目或拆批创建。')
    ).toBeInTheDocument();
  });
});
