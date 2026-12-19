import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentListItem } from '@storyforge/contracts';
import { AgentsPage } from './agents-page';
import { listAgents } from './agent-client';
import { getFeatureSettings } from '../settings/feature-settings-client';
import { FeatureSettingsProvider } from '../settings/feature-settings-context';
import { buildTestSnapshot } from '../settings/test-fixtures';

// W28 P1：智能体列表每页条数读运行时生效值（interface.agent_page_size）

vi.mock('./agent-client', () => ({
  listAgents: vi.fn(),
  getAgentDetail: vi.fn()
}));

vi.mock('../settings/feature-settings-client', () => ({
  getFeatureSettings: vi.fn(),
  updateFeatureSettings: vi.fn(),
  resetFeatureSetting: vi.fn()
}));

function agent(index: number): AgentListItem {
  return {
    id: `agent-${index}`,
    author_id: 'author-1',
    character_id: null,
    name: `智能体${index}`,
    platform: 'mock',
    platform_config: {},
    model_id: 'gpt-4o-mini',
    model_config: { temperature: 0.7, top_p: 1.0, max_tokens: 4096, system_prompt: '', stream: false, frequency_penalty: 0, presence_penalty: 0, response_format: 'text', stop: [] },
    status: 'active',
    is_default: false,
    description: '',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
    bound_tool_count: 0
  };
}

function renderPage(): void {
  render(
    <FeatureSettingsProvider>
      <MemoryRouter initialEntries={['/agents']}>
        <Routes>
          <Route path="/agents" element={<AgentsPage />} />
          <Route path="/agents/:agentId" element={<p>详情占位</p>} />
        </Routes>
      </MemoryRouter>
    </FeatureSettingsProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('智能体列表每页条数接入（W28 P1）', () => {
  it('没有覆盖时一页放得下就不分页（默认行为不变）', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(buildTestSnapshot());
    vi.mocked(listAgents).mockResolvedValue({ agents: [agent(1), agent(2), agent(3)] });
    renderPage();

    expect(await screen.findByRole('button', { name: '查看智能体 智能体3 详情' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '下一页' })).not.toBeInTheDocument();
  });

  it('作者覆盖 interface.agent_page_size 后按覆盖值分页', async () => {
    vi.mocked(getFeatureSettings).mockResolvedValue(
      buildTestSnapshot({ 'interface.agent_page_size': 2 })
    );
    vi.mocked(listAgents).mockResolvedValue({ agents: [agent(1), agent(2), agent(3)] });
    renderPage();

    expect(await screen.findByRole('button', { name: '查看智能体 智能体2 详情' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '查看智能体 智能体3 详情' })).not.toBeInTheDocument();
    expect(screen.getByText('第 1 / 2 页（共 3 条）')).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: '下一页' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: '查看智能体 智能体3 详情' })).toBeVisible()
    );
    expect(screen.queryByRole('button', { name: '查看智能体 智能体1 详情' })).not.toBeInTheDocument();
  });
});
