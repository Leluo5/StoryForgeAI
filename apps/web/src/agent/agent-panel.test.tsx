import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentListItem, AiToolListItem } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { AgentPanel } from './agent-panel';
import { listAgents, listTools, updateTool } from './agent-client';

vi.mock('./agent-client', () => ({
  listAgents: vi.fn(),
  listTools: vi.fn(),
  createAgent: vi.fn(),
  deleteAgent: vi.fn(),
  updateAgent: vi.fn(),
  updateTool: vi.fn(),
  DEFAULT_MODEL_CONFIG: {
    temperature: 0.7, top_p: 1.0, max_tokens: 2048, system_prompt: '',
    stream: false, frequency_penalty: 0, presence_penalty: 0, response_format: 'text', stop: []
  }
}));

const MODEL_CONFIG = {
  temperature: 0.7, top_p: 1.0, max_tokens: 2048, system_prompt: '',
  stream: false, frequency_penalty: 0, presence_penalty: 0, response_format: 'text' as const, stop: []
};

const toolAgent: AgentListItem = {
  id: 'agent-1', author_id: 'author-1', name: '库务助手', platform: 'mock', platform_config: {},
  model_id: 'gpt-4o-mini', model_config: MODEL_CONFIG, status: 'active', is_default: true,
  description: '负责库务任务', character_id: null,
  created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
  bound_tool_count: 2, knowledge_tool_bindable: true
};

const roleAgent: AgentListItem = {
  ...toolAgent,
  id: 'agent-role', name: '林墨', is_default: false, character_id: 'char-1',
  bound_tool_count: 0, knowledge_tool_bindable: false
};

const writingTool: AiToolListItem = {
  id: 'tool-continue', tool_id: 'continue', name: '续写', description: '续写章节', agent_id: null, enabled: true,
  created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
  bound_agent: null, group: 'writing'
};

const boundKnowledgeTool: AiToolListItem = {
  id: 'tool-auto-tag', tool_id: 'kb.auto_tag', name: '自动打标', description: null, agent_id: 'agent-1', enabled: true,
  created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z',
  bound_agent: { id: 'agent-1', name: '库务助手', platform: 'mock', model_id: 'gpt-4o-mini', status: 'active' },
  group: 'knowledge'
};

const freeKnowledgeTool: AiToolListItem = {
  ...boundKnowledgeTool, id: 'tool-structure', tool_id: 'kb.structure', name: '结构化拆分',
  agent_id: null, bound_agent: null
};

function mockData() {
  vi.mocked(listAgents).mockResolvedValue({ agents: [toolAgent, roleAgent] });
  vi.mocked(listTools).mockResolvedValue({ tools: [writingTool, boundKnowledgeTool, freeKnowledgeTool] });
}

/** 打开指定工具卡片的「配置」表单（卡片以 aria-label 定位，避免与写作工具同名按钮混淆） */
async function openToolForm(toolName: string): Promise<HTMLElement> {
  const card = await screen.findByRole('region', { name: `工具 ${toolName}` });
  await userEvent.click(within(card).getByRole('button', { name: '配置' }));
  return card;
}

describe('AgentPanel · 知识库工具绑定', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockData();
  });

  it('renders writing and knowledge tool groups separately', async () => {
    render(<AgentPanel />);
    expect(await screen.findByRole('heading', { name: '写作工具' })).toBeVisible();
    expect(screen.getByRole('heading', { name: '知识库工具' })).toBeVisible();
    expect(screen.getByRole('region', { name: '工具 续写' })).toBeVisible();
    expect(screen.getByRole('region', { name: '工具 自动打标' })).toBeVisible();
    expect(screen.getByRole('region', { name: '工具 结构化拆分' })).toBeVisible();
    // 知识库工具解绑后回落到系统内置兜底 Agent（与写作工具的默认 Agent 文案区分）
    expect(within(screen.getByRole('region', { name: '工具 自动打标' })).getByText('绑定 Agent：库务助手')).toBeVisible();
    expect(within(screen.getByRole('region', { name: '工具 结构化拆分' }))
      .getByText('未绑定 Agent（新任务使用系统内置兜底 Agent）')).toBeVisible();
  });

  it('only lists knowledge_bindable agents as knowledge tool candidates with bound_tool_count', async () => {
    render(<AgentPanel />);
    const card = await openToolForm('自动打标');
    const select = within(card).getByLabelText('绑定 Agent') as HTMLSelectElement;
    const labels = within(select).getAllByRole('option').map((option) => option.textContent);
    expect(labels).toEqual(['未绑定（新任务使用系统内置兜底 Agent）', '库务助手（2 个工具）（默认）']);
    // 角色 Agent 不出现在候选里，并给出被隐藏的原因
    expect(labels.some((label) => label?.includes('林墨'))).toBe(false);
    expect(within(card).getByRole('note')).toHaveTextContent('已隐藏 1 个角色 Agent');
  });

  it('keeps role agents in the writing tool candidate list', async () => {
    render(<AgentPanel />);
    const card = await openToolForm('续写');
    const select = within(card).getByLabelText('绑定 Agent') as HTMLSelectElement;
    const labels = within(select).getAllByRole('option').map((option) => option.textContent);
    expect(labels).toContain('林墨');
    expect(within(card).queryByRole('note')).toBeNull();
  });

  it('binds a knowledge tool to the selected agent', async () => {
    vi.mocked(updateTool).mockResolvedValue({ tool: boundKnowledgeTool, warning: null });
    render(<AgentPanel />);
    const card = await openToolForm('结构化拆分');
    await userEvent.selectOptions(within(card).getByLabelText('绑定 Agent'), 'agent-1');
    await userEvent.click(within(card).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(updateTool).toHaveBeenCalledWith('kb.structure', {
      name: '结构化拆分',
      agent_id: 'agent-1',
      enabled: true
    }));
    // 保存后重新拉取工具与 Agent 列表
    await waitFor(() => expect(listTools).toHaveBeenCalledTimes(2));
  });

  it('unbinds a knowledge tool by submitting agent_id: null', async () => {
    vi.mocked(updateTool).mockResolvedValue({ tool: freeKnowledgeTool, warning: null });
    render(<AgentPanel />);
    const card = await openToolForm('自动打标');
    await userEvent.selectOptions(within(card).getByLabelText('绑定 Agent'), '');
    await userEvent.click(within(card).getByRole('button', { name: '保存' }));
    await waitFor(() => expect(updateTool).toHaveBeenCalledWith('kb.auto_tag', {
      name: '自动打标',
      agent_id: null,
      enabled: true
    }));
  });

  it('shows a readable hint when the server rejects with 409 AGENT_NOT_BINDABLE', async () => {
    vi.mocked(updateTool).mockRejectedValue(
      new ApiError(409, 'CONFLICT', '角色 Agent 不能绑定知识库工具', { subcode: 'AGENT_NOT_BINDABLE' }, 'req-1')
    );
    render(<AgentPanel />);
    const card = await openToolForm('结构化拆分');
    await userEvent.selectOptions(within(card).getByLabelText('绑定 Agent'), 'agent-1');
    await userEvent.click(within(card).getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('alert'))
      .toHaveTextContent('该 Agent 是角色 Agent，不能绑定知识库工具，请改选其他 Agent');
  });

  it('surfaces a tool list load failure', async () => {
    vi.mocked(listTools).mockRejectedValue(new Error('工具清单读取失败'));
    render(<AgentPanel />);
    expect(await screen.findByRole('alert')).toHaveTextContent('工具清单读取失败');
  });
});
