import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { AgentListItem, AiToolListItem, AgentVersionSummary } from '@storyforge/contracts';
import { AgentDetailPage } from './agent-detail-page';
import { getAgentDetail, listAgentVersions, archiveAgent, restoreAgent, rollbackAgent, updateAgent, updateTool } from './agent-client';

vi.mock('./agent-client', () => ({
  getAgentDetail: vi.fn(),
  updateAgent: vi.fn(),
  updateTool: vi.fn(),
  listAgentVersions: vi.fn(),
  archiveAgent: vi.fn(),
  restoreAgent: vi.fn(),
  rollbackAgent: vi.fn(),
  DEFAULT_MODEL_CONFIG: {
    temperature: 0.7, top_p: 1.0, max_tokens: 2048, system_prompt: '',
    stream: false, frequency_penalty: 0, presence_penalty: 0,
    response_format: 'text', stop: []
  }
}));

const baseAgent: AgentListItem = {
  id: 'agent-1', author_id: 'a1', character_id: null, name: '灵感助手', platform: 'mock', platform_config: {},
  model_id: 'gpt-4o-mini', model_config: { temperature: 0.7, top_p: 1.0, max_tokens: 4096, system_prompt: '', stream: false, frequency_penalty: 0, presence_penalty: 0, response_format: 'text', stop: [] },
  status: 'active', is_default: true, description: '章节续写助手',
  created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-02T00:00:00.000Z',
  bound_tool_count: 0
};

const tools: AiToolListItem[] = [];

const versions: AgentVersionSummary[] = [
  { version_no: 3, change_type: 'update', note: '调整温度', created_at: '2026-01-03T00:00:00.000Z' },
  { version_no: 2, change_type: 'update', note: '加长 max_tokens', created_at: '2026-01-02T00:00:00.000Z' },
  { version_no: 1, change_type: 'create', note: '', created_at: '2026-01-01T00:00:00.000Z' }
];

function renderDetail() {
  return render(<MemoryRouter initialEntries={['/agents/agent-1']}><Routes>
    <Route path="/agents/:agentId" element={<AgentDetailPage />} />
    <Route path="/agents" element={<p>列表占位</p>} />
  </Routes></MemoryRouter>);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getAgentDetail).mockResolvedValue({ agent: baseAgent, tools });
  vi.mocked(listAgentVersions).mockResolvedValue({ versions });
});

describe('AgentDetailPage 生命周期 / 版本历史（T3.1）', () => {
  it('渲染版本历史列表且仅当前版本无回滚按钮', async () => {
    renderDetail();
    expect(await screen.findByText('版本历史')).toBeVisible();
    // 最新版本 v3 为当前（versions[0]），不显示回滚；v1/v2 显示
    expect(await screen.findByText('v1')).toBeVisible();
    expect(screen.getByText('v2')).toBeVisible();
    // v3 渲染两处（meta 徽章无；版本列表 + 卡片区）；用列表内文本断言
    const rollbackButtons = screen.getAllByRole('button', { name: '回滚' });
    expect(rollbackButtons).toHaveLength(2);
  });

  it('归档需二次确认，确认后调用 archiveAgent 并刷新', async () => {
    renderDetail();
    await screen.findByRole('heading', { name: '灵感助手' });
    await userEvent.click(screen.getByRole('button', { name: '归档' }));
    // 二次确认区出现
    expect(screen.getByText('确认归档此 Agent？')).toBeVisible();
    expect(archiveAgent).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: '确认归档' }));
    await waitFor(() => expect(archiveAgent).toHaveBeenCalledWith('agent-1'));
  });

  it('归档失败显示可读错误且不误报成功', async () => {
    vi.mocked(archiveAgent).mockRejectedValue(new Error('归档失败：版本冲突'));
    renderDetail();
    await screen.findByRole('heading', { name: '灵感助手' });
    await userEvent.click(screen.getByRole('button', { name: '归档' }));
    await userEvent.click(screen.getByRole('button', { name: '确认归档' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('归档失败：版本冲突');
  });

  it('归档态显示已归档徽章与恢复按钮，恢复调用 restoreAgent', async () => {
    vi.mocked(getAgentDetail).mockResolvedValue({
      agent: { ...baseAgent, status: 'disabled', is_archived: true },
      tools
    });
    renderDetail();
    expect(await screen.findByText('已归档')).toBeVisible();
    const restore = screen.getByRole('button', { name: '恢复' });
    await userEvent.click(restore);
    await waitFor(() => expect(restoreAgent).toHaveBeenCalledWith('agent-1'));
  });

  it('回滚到非当前版本需确认，确认后调用 rollbackAgent', async () => {
    renderDetail();
    await screen.findByText('v1');
    const rollback = screen.getAllByRole('button', { name: '回滚' }).at(0);
    expect(rollback).toBeDefined();
    await userEvent.click(rollback as HTMLButtonElement);
    // 二次确认（组件用全角问号「？」）
    await waitFor(() => expect(screen.getByText(/回滚到 v2？/)).toBeVisible());
    await userEvent.click(screen.getByRole('button', { name: '确认' }));
    await waitFor(() => expect(rollbackAgent).toHaveBeenCalledWith('agent-1', 2));
  });

  it('回滚失败显示可读错误', async () => {
    vi.mocked(rollbackAgent).mockRejectedValue(new Error('快照缺失'));
    renderDetail();
    await screen.findByText('v1');
    const rollback = screen.getAllByRole('button', { name: '回滚' }).at(0);
    expect(rollback).toBeDefined();
    await userEvent.click(rollback as HTMLButtonElement);
    await userEvent.click(screen.getByRole('button', { name: '确认' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('快照缺失');
  });
});
