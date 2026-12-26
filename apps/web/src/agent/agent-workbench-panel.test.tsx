import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { FlowProgress, GroupTreeNode } from '@storyforge/contracts';
import { AgentWorkbenchPanel } from './agent-workbench-panel';
import {
  provisionProject, bindRoles, getAgentGroupTree, createManualGroup,
  deleteManualGroup, setAgentGroup, getRoleProgress, resetRoleDefaultFlow,
  resetRoleProgress, switchTool
} from './agent-client';

vi.mock('./agent-client', () => ({
  provisionProject: vi.fn(),
  bindRoles: vi.fn(),
  getAgentGroupTree: vi.fn(),
  upsertGroupOverride: vi.fn(),
  deleteGroupOverride: vi.fn(),
  createManualGroup: vi.fn(),
  deleteManualGroup: vi.fn(),
  setAgentGroup: vi.fn(),
  getRoleProgress: vi.fn(),
  resetRoleProgress: vi.fn(),
  resetRoleDefaultFlow: vi.fn(),
  switchTool: vi.fn()
}));

// 角色客户端 mock（取作品角色列表）
vi.mock('../character/character-client', () => ({
  characterClient: {
    listCharacters: vi.fn()
  }
}));
import { characterClient } from '../character/character-client';

// runtime-flags：COLLAB_AGENT service-only 门控
const runtimeFlags = { enabled: false };
const RUNTIME_FLAGS_SNAPSHOT = { status: 'ready', flags: {}, serviceFlags: {}, warnings: [], error: null, loadedAt: null };
vi.mock('../editor/runtime-flags-client', () => ({
  subscribeRuntimeFlags: vi.fn(() => () => {}),
  getRuntimeFlagsState: vi.fn(() => RUNTIME_FLAGS_SNAPSHOT),
  readServiceOnlyFlag: vi.fn((key: string) => key === 'COLLAB_AGENT' ? runtimeFlags.enabled : false)
}));

const groupTree: GroupTreeNode[] = [
  { key: 'writing', name: '写作流', sort_order: 1, hidden: false, is_manual: false, children: [], agent_ids: [] },
  { key: 'manual-1', name: '我的分组', sort_order: 2, hidden: false, is_manual: true, children: [], agent_ids: ['agent-1'] }
];

const progress: FlowProgress = {
  project_id: 'proj-1', role_id: 'role-1', run_id: null, status: 'running', current_step: 4,
  completed_steps: [1, 2, 3], context: {}, last_error: '',
  steps: [
    { step_order: 1, status: 'done' }, { step_order: 2, status: 'done' },
    { step_order: 3, status: 'done' }, { step_order: 4, status: 'running' },
    { step_order: 5, status: 'pending' }
  ],
  started_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-02T00:00:00.000Z'
};

function renderPanel() {
  return render(<AgentWorkbenchPanel workId="proj-1" />);
}

beforeEach(() => {
  vi.clearAllMocks();
  runtimeFlags.enabled = true;
  vi.mocked(getAgentGroupTree).mockResolvedValue(groupTree);
  vi.mocked(characterClient.listCharacters).mockResolvedValue({
    items: [{ id: 'role-1', name: '主角' }], total: 1
  } as never);
  vi.mocked(getRoleProgress).mockResolvedValue(progress);
  vi.mocked(provisionProject).mockResolvedValue({ flowAgents: [], toolAgents: [] });
  vi.mocked(bindRoles).mockResolvedValue({ created: 1 });
  vi.mocked(createManualGroup).mockResolvedValue({ id: 'manual-2', name: '新分组' });
  vi.mocked(deleteManualGroup).mockResolvedValue({ ok: true });
  vi.mocked(setAgentGroup).mockResolvedValue({ id: 'agent-1', name: 'x', status: 'active', platform: 'mock', model_id: 'm', version_no: 1, created_at: '', updated_at: '' } as never);
  vi.mocked(resetRoleDefaultFlow).mockResolvedValue({ created: 1 });
  vi.mocked(resetRoleProgress).mockResolvedValue(progress);
  vi.mocked(switchTool).mockResolvedValue({ ok: true });
});

describe('AgentWorkbenchPanel（F-09 / T3.2）', () => {
  it('COLLAB_AGENT 关闭时面板不渲染且零请求', () => {
    runtimeFlags.enabled = false;
    renderPanel();
    expect(screen.getByTestId('agent-wb-off')).toBeVisible();
    expect(provisionProject).not.toHaveBeenCalled();
    expect(getAgentGroupTree).not.toHaveBeenCalled();
  });

  it('provision 成功初始化并绑定角色，且分组树刷新', async () => {
    renderPanel();
    await userEvent.click(screen.getByRole('button', { name: /初始化默认流并绑定角色/ }));
    await waitFor(() => {
      expect(provisionProject).toHaveBeenCalledWith('proj-1');
      expect(bindRoles).toHaveBeenCalledWith('proj-1');
    });
    expect(await screen.findByText(/作品级 Agent 已初始化/)).toBeVisible();
    expect(getAgentGroupTree).toHaveBeenCalledTimes(2); // 初始 + 刷新
  });

  it('provision 失败显示可读错误', async () => {
    vi.mocked(provisionProject).mockRejectedValue(new Error('无权限'));
    renderPanel();
    await userEvent.click(screen.getByRole('button', { name: /初始化默认流并绑定角色/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('无权限');
  });

  it('创建手动分组成功并刷新分组树', async () => {
    renderPanel();
    await userEvent.click(screen.getByRole('button', { name: '+ 新建分组' }));
    await userEvent.type(screen.getByPlaceholderText('分组名称'), '新分组');
    await userEvent.click(screen.getByRole('button', { name: '创建' }));
    await waitFor(() => expect(createManualGroup).toHaveBeenCalledWith('proj-1', { name: '新分组' }));
  });

  it('删除手动分组需确认且调用 deleteManualGroup', async () => {
    renderPanel();
    await screen.findByText('我的分组');
    await userEvent.click(screen.getByRole('button', { name: '删除' }));
    await waitFor(() => expect(deleteManualGroup).toHaveBeenCalledWith('proj-1', 'manual-1'));
  });

  it('把 Agent 移出手动分组调用 setAgentGroup(agentId, null)', async () => {
    renderPanel();
    await screen.findByText('我的分组');
    await userEvent.click(screen.getByRole('button', { name: '移出' }));
    await waitFor(() => expect(setAgentGroup).toHaveBeenCalledWith('agent-1', null));
  });

  it('选择角色后加载并渲染流程进度，running 步骤显示进行中', async () => {
    renderPanel();
    // 等角色 option 渲染完成后再选择
    await screen.findByRole('option', { name: '主角' });
    await userEvent.selectOptions(screen.getByLabelText('选择角色'), 'role-1');
    await waitFor(() => expect(getRoleProgress).toHaveBeenCalledWith('role-1'));
    expect(await screen.findByText('运行中')).toBeVisible(); // progress.status
    expect(screen.getByText('进行中')).toBeVisible(); // step4 running
    // step1-3 三个 done 步骤均显示「已完成」
    expect(screen.getAllByText('已完成')).toHaveLength(3);
  });

  it('重置进度调用 resetRoleProgress', async () => {
    renderPanel();
    await screen.findByRole('option', { name: '主角' });
    await userEvent.selectOptions(screen.getByLabelText('选择角色'), 'role-1');
    await screen.findByText('运行中');
    await userEvent.click(screen.getByRole('button', { name: '重置进度' }));
    await waitFor(() => expect(resetRoleProgress).toHaveBeenCalledWith('role-1'));
  });

  it('补缺失默认流调用 resetRoleDefaultFlow(fill)', async () => {
    renderPanel();
    await screen.findByRole('option', { name: '主角' });
    await userEvent.selectOptions(screen.getByLabelText('选择角色'), 'role-1');
    await screen.findByText('运行中');
    await userEvent.click(screen.getByRole('button', { name: '补缺失默认流' }));
    await waitFor(() => expect(resetRoleDefaultFlow).toHaveBeenCalledWith('role-1', 'fill'));
  });

  it('工具开关调用 switchTool(workId, toolName, agentId)', async () => {
    renderPanel();
    await userEvent.type(screen.getByPlaceholderText('工具名（如 knowledge_search）'), 'knowledge_search');
    await userEvent.type(screen.getByPlaceholderText('Agent ID'), 'agent-1');
    await userEvent.click(screen.getByRole('button', { name: '切换绑定 Agent' }));
    await waitFor(() => expect(switchTool).toHaveBeenCalledWith('proj-1', 'knowledge_search', 'agent-1'));
  });

  it('工具开关失败显示可读错误', async () => {
    vi.mocked(switchTool).mockRejectedValue(new Error('工具未注册'));
    renderPanel();
    await userEvent.type(screen.getByPlaceholderText('工具名（如 knowledge_search）'), 'knowledge_search');
    await userEvent.type(screen.getByPlaceholderText('Agent ID'), 'agent-1');
    await userEvent.click(screen.getByRole('button', { name: '切换绑定 Agent' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('工具未注册');
  });
});
