import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { KnowledgeEntryDetail } from '@storyforge/contracts';
import { EntryDetail } from './entry-detail';

// M3c-5 T08：建议区依赖的知识库建议接口在此 mock（默认测试不触网）
const suggestEntryTags = vi.fn() as Mock;
const listEntryTagSuggestions = vi.fn() as Mock;
const decideEntryTagSuggestions = vi.fn() as Mock;

vi.mock('./knowledge-client', () => ({
  knowledgeClient: {
    suggestEntryTags: (...args: unknown[]) => suggestEntryTags(...args),
    listEntryTagSuggestions: (...args: unknown[]) => listEntryTagSuggestions(...args),
    decideEntryTagSuggestions: (...args: unknown[]) => decideEntryTagSuggestions(...args)
  }
}));

const detail = (overrides: Partial<KnowledgeEntryDetail> = {}): KnowledgeEntryDetail => ({
  kind: 'entry',
  id: 'e1',
  entry_type: 'novel',
  title: '测试小说',
  excerpt: '摘要',
  tags: ['设定'],
  structure_status: 'ready',
  type_source: 'manual',
  favorite: false,
  pinned: false,
  created_at: '2026-11-24T00:00:00.000Z',
  updated_at: '2026-11-24T00:00:00.000Z',
  original_text: '第一行\n第二行',
  structured: {
    entry_type: 'novel',
    characters: [{ name: '小明', role: '主角', description: '勇敢' }],
    plot_lines: [{ type: 'main', summary: '冒险故事' }],
    narrative_style: ['第一人称'],
    world_setting: '现代都市'
  },
  outline: null,
  version: 3,
  content_hash: 'hash',
  ...overrides
});

describe('EntryDetail', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // 每个用例默认关闭 knowledge-tag-v2，保持旧行为（建议区不渲染）
    window.localStorage.removeItem('knowledge-tag-v2');
    listEntryTagSuggestions.mockResolvedValue([]);
    decideEntryTagSuggestions.mockResolvedValue({ accepted: 0, ignored: 0, already_decided: [] });
  });

  it('shows a placeholder when nothing is selected', () => {
    render(<EntryDetail detail={null} loading={false} versionConflict={null} onReload={() => {}} />);
    expect(screen.getByText('选择左侧条目查看详情。')).toBeInTheDocument();
  });

  it('renders original text by default', () => {
    render(<EntryDetail detail={detail()} loading={false} versionConflict={null} onReload={() => {}} />);
    expect(screen.getByText('测试小说')).toBeInTheDocument();
    expect(screen.getByText('第一行')).toBeInTheDocument();
    expect(screen.getByText('第二行')).toBeInTheDocument();
  });

  it('switches to structured view and renders novel blocks', async () => {
    render(<EntryDetail detail={detail()} loading={false} versionConflict={null} onReload={() => {}} />);
    await userEvent.click(screen.getByRole('tab', { name: '结构化' }));
    expect(screen.getByText('冒险故事')).toBeInTheDocument();
    expect(screen.getByText('小明')).toBeInTheDocument();
    expect(screen.getByText('第一人称')).toBeInTheDocument();
  });

  it('disables structured tab when structure is not ready', () => {
    render(<EntryDetail detail={detail({ structure_status: 'pending', structured: null })}
      loading={false} versionConflict={null} onReload={() => {}} />);
    expect(screen.getByRole('tab', { name: '结构化' })).toBeDisabled();
  });

  it('renders version conflict banner and triggers reload', async () => {
    const onReload = vi.fn();
    render(<EntryDetail detail={detail()} loading={false} versionConflict={{ currentVersion: 5 }} onReload={onReload} />);
    expect(screen.getByRole('alert')).toHaveTextContent('服务器版本 5');
    await userEvent.click(screen.getByRole('button', { name: '重新加载' }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('renders paper structured blocks', async () => {
    const paper = detail({
      entry_type: 'paper',
      structured: {
        entry_type: 'paper',
        research_question: '如何写作？',
        research_method: '实验',
        core_conclusion: '有效',
        limitation: '样本小',
        design_insight: '启发'
      }
    });
    render(<EntryDetail detail={paper} loading={false} versionConflict={null} onReload={() => {}} />);
    await userEvent.click(screen.getByRole('tab', { name: '结构化' }));
    expect(screen.getByText('如何写作？')).toBeInTheDocument();
    expect(screen.getByText('实验')).toBeInTheDocument();
  });

  // ── M3c-5 T08：标签建议区（受 knowledge-tag-v2 开关控制） ──

  it('renders tag suggestion panel when knowledge-tag-v2 flag is on', async () => {
    window.localStorage.setItem('knowledge-tag-v2', '1');
    listEntryTagSuggestions.mockResolvedValue([
      {
        id: 's1',
        entry_id: 'e1',
        name: '世界观',
        slug: 'worldview',
        category: 'theme',
        confidence: 0.72,
        source: 'rule',
        reason: null,
        status: 'pending',
        created_at: '2026-11-24T00:00:00.000Z',
        decided_at: null
      }
    ]);
    render(<EntryDetail detail={detail()} loading={false} versionConflict={null} onReload={() => {}} />);
    expect(await screen.findByText('标签建议')).toBeInTheDocument();
    expect(screen.getByText('世界观')).toBeInTheDocument();
    expect(screen.getByText('72%')).toBeInTheDocument();
    expect(listEntryTagSuggestions).toHaveBeenCalledWith('e1', { status: 'pending' });
  });

  it('hides tag suggestion panel when knowledge-tag-v2 flag is off', () => {
    window.localStorage.removeItem('knowledge-tag-v2');
    render(<EntryDetail detail={detail()} loading={false} versionConflict={null} onReload={() => {}} />);
    expect(screen.queryByText('标签建议')).not.toBeInTheDocument();
    expect(listEntryTagSuggestions).not.toHaveBeenCalled();
  });

  it('does not render tag suggestion panel while loading', () => {
    window.localStorage.setItem('knowledge-tag-v2', '1');
    render(<EntryDetail detail={detail()} loading versionConflict={null} onReload={() => {}} />);
    expect(screen.getByText('正在加载详情…')).toBeInTheDocument();
    expect(screen.queryByText('标签建议')).not.toBeInTheDocument();
    expect(listEntryTagSuggestions).not.toHaveBeenCalled();
  });
});
