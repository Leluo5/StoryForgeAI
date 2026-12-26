import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { act } from 'react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { Workflow, WorkflowListItem, AiTask } from '@storyforge/contracts';
import { WorkflowsPage } from './workflows-page';
import {
  listWorkflows,
  createWorkflow,
  updateWorkflow,
  archiveWorkflow,
  restoreWorkflow,
  deleteWorkflow,
  listWorkflowVersions,
  rollbackWorkflow,
  runWorkflow,
  getWorkflowRunStatus
} from './workflow-client';

vi.mock('./workflow-client', () => ({
  listWorkflows: vi.fn(),
  createWorkflow: vi.fn(),
  updateWorkflow: vi.fn(),
  archiveWorkflow: vi.fn(),
  restoreWorkflow: vi.fn(),
  deleteWorkflow: vi.fn(),
  listWorkflowVersions: vi.fn(),
  rollbackWorkflow: vi.fn(),
  runWorkflow: vi.fn(),
  getWorkflowRunStatus: vi.fn()
}));

// T3.3：运行门控依赖 runtime-flags service-only 键，默认关；运行用例需 mock 打开 AI_WORKFLOW_RUN
const runtimeFlags = { enabled: false };
// getSnapshot 需返回稳定引用，避免 useSyncExternalStore 重复渲染
const RUNTIME_FLAGS_SNAPSHOT = { status: 'ready', flags: {}, serviceFlags: {}, warnings: [], error: null, loadedAt: null };
vi.mock('../editor/runtime-flags-client', () => ({
  subscribeRuntimeFlags: vi.fn(() => () => {}),
  getRuntimeFlagsState: vi.fn(() => RUNTIME_FLAGS_SNAPSHOT),
  readServiceOnlyFlag: vi.fn((key: string) => key === 'AI_WORKFLOW_RUN' ? runtimeFlags.enabled : false)
}));

const baseWorkflow: WorkflowListItem = {
  id: 'wf-1',
  author_id: 'author-1',
  name: '主线创作',
  description: '按章节生成主线剧情',
  status: 'active',
  platform: 'coze',
  platform_config: { workflow_id: 'wf-abc', workspace_id: 'ws-xyz' },
  llm_config: { model: 'gpt-4o-mini' },
  source: 'manual',
  version_no: 3,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-03T00:00:00.000Z',
  archived_at: null
};

/** 完整工作流（含 versions 快照），用于 workflowResponse 类 mock */
const baseWorkflowFull: Workflow = { ...baseWorkflow, versions: [] };

function renderPage() {
  return render(<MemoryRouter initialEntries={['/workflows']}><Routes>
    <Route path="/workflows" element={<WorkflowsPage />} />
  </Routes></MemoryRouter>);
}

beforeEach(() => {
  vi.clearAllMocks();
  runtimeFlags.enabled = false;
  vi.mocked(listWorkflows).mockResolvedValue({ workflows: [], total: 0 });
  vi.mocked(listWorkflowVersions).mockResolvedValue({ versions: [], version_no: 3 });
});

describe('WorkflowsPage', () => {
  it('renders the header with title and subtitle', async () => {
    renderPage();
    expect(screen.getByRole('heading', { name: '工作流管理' })).toBeVisible();
    expect(screen.getByText('编排创作工作流：自动化流程与规则配置')).toBeVisible();
    // 空状态
    expect(await screen.findByText(/暂无工作流/)).toBeVisible();
  });

  it('renders a card per workflow with status badge and meta', async () => {
    vi.mocked(listWorkflows).mockResolvedValue({ workflows: [baseWorkflow], total: 1 });
    renderPage();
    expect(await screen.findByText('主线创作')).toBeVisible();
    expect(screen.getByText('按章节生成主线剧情')).toBeVisible();
    // 状态徽标（用 data-status 精确定位，避免与筛选下拉 option 文本歧义）
    expect(document.querySelector('[data-status="active"]')).toHaveTextContent('启用');
    expect(screen.getByText('Coze')).toBeVisible();
    expect(screen.getByText('模型：gpt-4o-mini')).toBeVisible();
    expect(screen.getByText('v3')).toBeVisible();
  });

  it('shows a disabled badge for disabled workflow', async () => {
    vi.mocked(listWorkflows).mockResolvedValue({
      workflows: [{ ...baseWorkflow, status: 'disabled' }], total: 1
    });
    renderPage();
    expect(await screen.findByText('停用', { selector: '[data-status="disabled"]' })).toBeVisible();
    // 停用状态显示「启用」按钮
    expect(screen.getByRole('button', { name: '启用' })).toBeVisible();
  });

  it('shows archived actions for archived workflow', async () => {
    vi.mocked(listWorkflows).mockResolvedValue({
      workflows: [{
        ...baseWorkflow, status: 'archived', archived_at: '2026-02-01T00:00:00.000Z'
      }], total: 1
    });
    renderPage();
    expect(await screen.findByText('已归档', { selector: '[data-status="archived"]' })).toBeVisible();
    expect(screen.getByRole('button', { name: '恢复' })).toBeVisible();
    // 归档态不显示编辑
    expect(screen.queryByRole('button', { name: '编辑' })).toBeNull();
  });

  it('filters workflows by keyword and status', async () => {
    renderPage();
    await userEvent.type(screen.getByPlaceholderText('搜索工作流名称 / 描述'), '主线');
    await waitFor(() => expect(listWorkflows).toHaveBeenCalledWith(
      expect.objectContaining({ keyword: '主线', page: 1 })
    ));

    await userEvent.selectOptions(screen.getByLabelText('按状态过滤'), 'archived');
    await waitFor(() => expect(listWorkflows).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'archived', page: 1 })
    ));
  });

  it('creates a workflow via the inline form', async () => {
    vi.mocked(createWorkflow).mockResolvedValue({ workflow: baseWorkflowFull });
    renderPage();

    await userEvent.click(screen.getByRole('button', { name: /新建工作流/ }));
    expect(screen.getByLabelText(/新建工作流/)).toBeVisible();

    await userEvent.type(screen.getByLabelText(/名称/), '支线生成');
    // 新建表单会预填 model: 'gpt-4o-mini'，必须先清空再输入，否则会被 append 成 'gpt-4o-miniclaude-3-5-sonnet'
    const modelInput = screen.getByLabelText(/模型（llm_config.model）/);
    await userEvent.clear(modelInput);
    await userEvent.type(modelInput, 'claude-3-5-sonnet');
    await userEvent.click(screen.getByRole('button', { name: '保存' }));

    // 断言 createWorkflow 收到的完整载荷：默认字段 description 为空串、platform_config 为空对象
    await waitFor(() => expect(createWorkflow).toHaveBeenCalledWith(expect.objectContaining({
      name: '支线生成',
      description: '',
      llm_config: { model: 'claude-3-5-sonnet' },
      platform_config: {}
    })));
  });

  it('edits a workflow and persists changes', async () => {
    vi.mocked(listWorkflows).mockResolvedValue({ workflows: [baseWorkflow], total: 1 });
    vi.mocked(updateWorkflow).mockResolvedValue({ workflow: baseWorkflowFull });
    renderPage();

    await screen.findByText('主线创作');
    await userEvent.click(screen.getByRole('button', { name: '编辑' }));
    const nameInput = screen.getByLabelText(/名称/);
    expect(nameInput).toHaveValue('主线创作');

    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, '主线创作改');
    await userEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(updateWorkflow).toHaveBeenCalledWith('wf-1', expect.objectContaining({
      name: '主线创作改'
    })));
  });

  it('toggles workflow status between active and disabled', async () => {
    vi.mocked(listWorkflows).mockResolvedValue({ workflows: [baseWorkflow], total: 1 });
    vi.mocked(updateWorkflow).mockResolvedValue({ workflow: baseWorkflowFull });
    renderPage();

    await screen.findByText('主线创作');
    await userEvent.click(screen.getByRole('button', { name: '停用' }));
    await waitFor(() => expect(updateWorkflow).toHaveBeenCalledWith('wf-1', { status: 'disabled' }));
  });

  it('archives a workflow after confirmation', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(listWorkflows).mockResolvedValue({ workflows: [baseWorkflow], total: 1 });
    vi.mocked(archiveWorkflow).mockResolvedValue({ workflow: { ...baseWorkflowFull, status: 'archived' } });
    renderPage();

    await screen.findByText('主线创作');
    await userEvent.click(screen.getByRole('button', { name: '归档' }));

    await waitFor(() => expect(archiveWorkflow).toHaveBeenCalledWith('wf-1', { note: '手动归档' }));
    confirmSpy.mockRestore();
  });

  it('restores an archived workflow after confirmation', async () => {
    vi.mocked(listWorkflows).mockResolvedValue({
      workflows: [{ ...baseWorkflow, status: 'archived', archived_at: '2026-02-01T00:00:00.000Z' }], total: 1
    });
    vi.mocked(restoreWorkflow).mockResolvedValue({ workflow: baseWorkflowFull });
    renderPage();

    await screen.findByText('主线创作');
    await userEvent.click(screen.getByRole('button', { name: '恢复' }));

    await waitFor(() => expect(restoreWorkflow).toHaveBeenCalledWith('wf-1'));
  });

  it('deletes a workflow after confirmation', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(listWorkflows).mockResolvedValue({ workflows: [baseWorkflow], total: 1 });
    vi.mocked(deleteWorkflow).mockResolvedValue({ deleted: true, id: 'wf-1' });
    renderPage();

    await screen.findByText('主线创作');
    await userEvent.click(screen.getByRole('button', { name: '删除' }));

    await waitFor(() => expect(deleteWorkflow).toHaveBeenCalledWith('wf-1', true));
    confirmSpy.mockRestore();
  });

  it('opens version history and rolls back to a target version', async () => {
    vi.mocked(listWorkflows).mockResolvedValue({ workflows: [baseWorkflow], total: 1 });
    vi.mocked(listWorkflowVersions).mockResolvedValue({
      version_no: 3,
      versions: [
        { version_no: 3, change_type: 'update', note: '', created_at: '2026-01-03T00:00:00.000Z' },
        { version_no: 1, change_type: 'create', note: '', created_at: '2026-01-01T00:00:00.000Z' }
      ]
    });
    vi.mocked(rollbackWorkflow).mockResolvedValue({ workflow: baseWorkflowFull });
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderPage();

    await screen.findByText('主线创作');
    await userEvent.click(screen.getByRole('button', { name: '查看版本历史' }));

    expect(await screen.findByText('v1')).toBeVisible();
    // 组件为版本号 span 暴露了 data-version-no 属性；这里用 selector 精确定位版本列表项，
    // 避免与卡片 meta 里同样显示 "v3" 的文本歧义（getByText('v3') 会因多匹配而报错）
    expect(screen.getAllByText('v3', { selector: '[data-version-no]' }).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('v3', { selector: '[data-version-no]' })).toBeVisible();
    // 当前版本 v3 不显示回滚按钮，v1 显示
    const rollbackBtn = screen.getByRole('button', { name: '回滚到此版本' });
    await userEvent.click(rollbackBtn);

    await waitFor(() => expect(rollbackWorkflow).toHaveBeenCalledWith('wf-1', 1, { note: '回滚至 v1' }));
    confirmSpy.mockRestore();
  });

  it('surfaces a load error', async () => {
    vi.mocked(listWorkflows).mockRejectedValue(new Error('网络错误'));
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('网络错误');
  });
});

// ── F-10 / T3.3 工作流运行 ──

describe('WorkflowsPage 运行（AI_WORKFLOW_RUN 门控）', () => {
  /** 构造一条 AiTask 运行状态 */
  function makeTask(status: AiTask['status'], error: Record<string, unknown> | null = null): AiTask {
    return {
      id: 'task-1',
      work_id: null,
      chapter_id: null,
      scope: 'workflow_run',
      tool: 'workflow_run',
      agent_id: null,
      input_summary: {},
      base_version: 0,
      status,
      event_seq: 0,
      result_revision_set_id: null,
      error,
      attempts: 1,
      created_by: 'author-1',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z'
    };
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it('关闭态（AI_WORKFLOW_RUN 关）不渲染运行按钮，且零请求', async () => {
    vi.mocked(listWorkflows).mockResolvedValue({ workflows: [baseWorkflow], total: 1 });
    renderPage();
    await screen.findByText('主线创作');
    // 门控关闭：无「运行」按钮
    expect(screen.queryByRole('button', { name: '运行' })).not.toBeInTheDocument();
    expect(runWorkflow).not.toHaveBeenCalled();
  });

  it('未配置 workflow_id 或停用态时运行按钮禁用', async () => {
    runtimeFlags.enabled = true;
    vi.mocked(listWorkflows).mockResolvedValue({
      workflows: [
        { ...baseWorkflow, id: 'wf-empty', name: '未配置流', platform_config: { workflow_id: '', workspace_id: '' } },
        { ...baseWorkflow, id: 'wf-disabled', name: '停用流', status: 'disabled' }
      ],
      total: 2
    });
    renderPage();
    await screen.findByText('未配置流');
    const runButtons = screen.getAllByRole('button', { name: '运行' });
    // 两个工作流各一个运行按钮，均禁用（未配置 / 停用）
    expect(runButtons).toHaveLength(2);
    runButtons.forEach((btn) => expect(btn).toBeDisabled());
  });

  it('发起运行后 202 入队并轮询到终态停止', async () => {
    runtimeFlags.enabled = true;
    vi.useFakeTimers();
    vi.mocked(listWorkflows).mockResolvedValue({ workflows: [baseWorkflow], total: 1 });
    vi.mocked(runWorkflow).mockResolvedValue({ aiTaskId: 'task-1' });
    // 首轮 running，次轮 succeeded（终态）
    vi.mocked(getWorkflowRunStatus)
      .mockResolvedValueOnce(makeTask('running'))
      .mockResolvedValueOnce(makeTask('succeeded'));

    renderPage();
    // flush 初始加载微任务
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByText('主线创作')).toBeVisible();
    // fake timers 下用 fireEvent（userEvent 的 advanceTimers 会死锁）
    fireEvent.click(screen.getByRole('button', { name: '运行' }));
    await act(async () => { await Promise.resolve(); });

    // T4.4：缺省由客户端生成 idempotency_key（UUID）
    expect(runWorkflow).toHaveBeenCalledWith('wf-1', expect.objectContaining({ idempotencyKey: expect.any(String) }));
    const submittedKey = vi.mocked(runWorkflow).mock.calls.at(0)?.[1]?.idempotencyKey;
    expect(submittedKey).toBeTruthy();
    // 推进一次轮询（running）
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(screen.getByText(/运行状态：运行中/)).toBeVisible();
    // 再推进一次轮询（succeeded 终态，停止）
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(screen.getByText(/运行状态：已完成/)).toBeVisible();
    expect(getWorkflowRunStatus).toHaveBeenCalledTimes(2);
    // 终态后不再轮询（再推进无第三次查询）
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(getWorkflowRunStatus).toHaveBeenCalledTimes(2);
  });

  it('运行提交期间按钮禁用且不重复提交（T4.4 请求期禁用复用键）', async () => {
    runtimeFlags.enabled = true;
    vi.mocked(listWorkflows).mockResolvedValue({ workflows: [baseWorkflow], total: 1 });
    let resolveRun!: (v: { aiTaskId: string }) => void;
    vi.mocked(runWorkflow).mockImplementation(
      () => new Promise((resolve) => { resolveRun = resolve; })
    );
    renderPage();
    await screen.findByText('主线创作');

    const runButton = screen.getByRole('button', { name: '运行' });
    await userEvent.click(runButton);
    // 提交期按钮禁用
    expect(runButton).toBeDisabled();
    // pending 期间再次点击不产生第二次提交
    await userEvent.click(runButton).catch(() => undefined);
    expect(runWorkflow).toHaveBeenCalledTimes(1);
    // 首个请求携带 idempotency_key
    const firstKey = vi.mocked(runWorkflow).mock.calls.at(0)?.[1]?.idempotencyKey;
    expect(firstKey).toBeTruthy();

    // resolve 后按钮恢复可用，可再次发起（键被清空 → 生成新键）
    await act(async () => { resolveRun({ aiTaskId: 'task-1' }); await Promise.resolve(); });
    expect(runButton).not.toBeDisabled();
    // 清除轮询定时器避免测试悬挂（真实 timers 下 3s 后仍会触发；测试结束前清理）
    await act(async () => { await Promise.resolve(); });
  });

  it('运行失败显示错误摘要且停止轮询', async () => {
    runtimeFlags.enabled = true;
    vi.useFakeTimers();
    vi.mocked(listWorkflows).mockResolvedValue({ workflows: [baseWorkflow], total: 1 });
    vi.mocked(runWorkflow).mockResolvedValue({ aiTaskId: 'task-1' });
    vi.mocked(getWorkflowRunStatus).mockResolvedValue(makeTask('failed', { message: '上游超时', code: 'UPSTREAM_TIMEOUT' }));

    renderPage();
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(screen.getByText('主线创作')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '运行' }));
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });

    expect(screen.getByText(/运行状态：失败/)).toBeVisible();
    expect(screen.getByText('上游超时')).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(getWorkflowRunStatus).toHaveBeenCalledTimes(1);
  });

  it('运行提交失败（网络错误）在卡片内显示可读错误', async () => {
    runtimeFlags.enabled = true;
    vi.mocked(listWorkflows).mockResolvedValue({ workflows: [baseWorkflow], total: 1 });
    vi.mocked(runWorkflow).mockRejectedValue(new Error('网络错误'));
    renderPage();
    await screen.findByText('主线创作');
    await userEvent.click(screen.getByRole('button', { name: '运行' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('网络错误');
  });
});
