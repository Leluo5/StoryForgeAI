// ============================================================================
// M3c-5 知识库增强 · T08 详情建议区测试
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §6.2
//
// 覆盖：
//   - 挂载后拉取 pending 建议并渲染虚线 Chip + 置信度百分比
//   - 逐条「采纳」（decide action=accept + onTagsChanged）与「忽略」（action=ignore）
//   - 「全部采纳高置信」：只提交 confidence >= 0.8 的建议；无高置信时禁用
//   - 「生成建议」/「预填高置信」分别传 undefined 与 { apply_prefill: true }
//   - 429 限流码与 409 已处理码的专属提示
//   - 无建议时的空态
// ============================================================================

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { KnowledgeTagSuggestion } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { TagSuggestionPanel } from './tag-suggestion-panel';

/** 构造与真实请求层一致的错误对象（含 code 字段） */
function apiFailure(code: string, status: number): ApiError {
  return new ApiError(status, code, code, undefined, '');
}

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

const suggestion = (overrides: Partial<KnowledgeTagSuggestion> = {}): KnowledgeTagSuggestion => ({
  id: 's1',
  entry_id: 'e1',
  name: '世界观',
  slug: 'worldview',
  category: 'theme',
  confidence: 0.72,
  source: 'rule',
  reason: '正文反复出现大陆与城邦',
  status: 'pending',
  created_at: '2026-11-24T00:00:00.000Z',
  decided_at: null,
  ...overrides
});

beforeEach(() => {
  vi.clearAllMocks();
  listEntryTagSuggestions.mockResolvedValue([suggestion()]);
  decideEntryTagSuggestions.mockResolvedValue({ accepted: 1, ignored: 0, already_decided: [] });
  suggestEntryTags.mockResolvedValue({
    items: [suggestion({ id: 's2', name: '人物' })],
    candidates: [{ name: '伏笔', category: 'craft', confidence: 0.85, reason: '结尾留悬念' }],
    llm_dropped: false,
    prefilled: []
  });
});

describe('TagSuggestionPanel', () => {
  it('加载后渲染建议 Chip 与置信度百分比，并调用建议列表接口', async () => {
    render(<TagSuggestionPanel entryId="e1" onTagsChanged={vi.fn()} />);
    expect(await screen.findByText('世界观')).toBeInTheDocument();
    expect(screen.getByText('72%')).toBeInTheDocument();
    expect(screen.getByText('规则')).toBeInTheDocument();
    expect(listEntryTagSuggestions).toHaveBeenCalledWith('e1', { status: 'pending' });
  });

  it('点某条「采纳」提交 accept 并通知父级刷新', async () => {
    const onTagsChanged = vi.fn();
    const user = userEvent.setup();
    render(<TagSuggestionPanel entryId="e1" onTagsChanged={onTagsChanged} />);
    await screen.findByText('世界观');
    await user.click(screen.getByRole('button', { name: '采纳建议 世界观' }));
    await waitFor(() => {
      expect(decideEntryTagSuggestions).toHaveBeenCalledWith('e1', { ids: ['s1'], action: 'accept' });
    });
    expect(onTagsChanged).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('暂无标签建议。')).toBeInTheDocument();
  });

  it('点「忽略」提交 ignore 且不通知父级', async () => {
    const onTagsChanged = vi.fn();
    const user = userEvent.setup();
    render(<TagSuggestionPanel entryId="e1" onTagsChanged={onTagsChanged} />);
    await screen.findByText('世界观');
    await user.click(screen.getByRole('button', { name: '忽略建议 世界观' }));
    await waitFor(() => {
      expect(decideEntryTagSuggestions).toHaveBeenCalledWith('e1', { ids: ['s1'], action: 'ignore' });
    });
    expect(onTagsChanged).not.toHaveBeenCalled();
  });

  it('存在 ≥0.8 建议时「全部采纳高置信」可用且只提交高置信项', async () => {
    listEntryTagSuggestions.mockResolvedValue([
      suggestion({ id: 's1', confidence: 0.86 }),
      suggestion({ id: 's2', confidence: 0.7 })
    ]);
    const user = userEvent.setup();
    render(<TagSuggestionPanel entryId="e1" onTagsChanged={vi.fn()} />);
    await screen.findByText('86%');
    const button = screen.getByRole('button', { name: '全部采纳高置信' });
    expect(button).toBeEnabled();
    await user.click(button);
    await waitFor(() => {
      expect(decideEntryTagSuggestions).toHaveBeenCalledWith('e1', { ids: ['s1'], action: 'accept' });
    });
  });

  it('全为低置信建议时「全部采纳高置信」禁用并说明原因', async () => {
    listEntryTagSuggestions.mockResolvedValue([suggestion({ id: 's1', confidence: 0.7 })]);
    render(<TagSuggestionPanel entryId="e1" onTagsChanged={vi.fn()} />);
    await screen.findByText('70%');
    const button = screen.getByRole('button', { name: '全部采纳高置信' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '暂无高置信建议（≥0.8）');
  });

  it('「生成建议」默认只返回不写库，「预填高置信」带 apply_prefill', async () => {
    const user = userEvent.setup();
    render(<TagSuggestionPanel entryId="e1" onTagsChanged={vi.fn()} />);
    await screen.findByText('世界观');
    await user.click(screen.getByRole('button', { name: '生成建议' }));
    await waitFor(() => {
      expect(suggestEntryTags).toHaveBeenCalledWith('e1', undefined);
    });
    expect(screen.getByText('伏笔')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '预填高置信' }));
    await waitFor(() => {
      expect(suggestEntryTags).toHaveBeenCalledWith('e1', { apply_prefill: true });
    });
  });

  it('429 限流码给出限流提示', async () => {
    listEntryTagSuggestions.mockRejectedValue(
      apiFailure('KNOWLEDGE_TAG_SUGGEST_RATE_LIMITED', 429)
    );
    render(<TagSuggestionPanel entryId="e1" onTagsChanged={vi.fn()} />);
    expect(await screen.findByText('建议过于频繁，请 1 分钟后再试')).toBeInTheDocument();
  });

  it('409 已处理码给出已处理提示并刷新列表', async () => {
    listEntryTagSuggestions.mockRejectedValue(
      apiFailure('KNOWLEDGE_TAG_SUGGEST_ALREADY_DECIDED', 409)
    );
    render(<TagSuggestionPanel entryId="e1" onTagsChanged={vi.fn()} />);
    expect(await screen.findByText('该建议已处理，列表已刷新。')).toBeInTheDocument();
  });

  it('无建议时展示空态文案', async () => {
    listEntryTagSuggestions.mockResolvedValue([]);
    render(<TagSuggestionPanel entryId="e1" onTagsChanged={vi.fn()} />);
    expect(await screen.findByText('暂无标签建议。')).toBeInTheDocument();
  });
});