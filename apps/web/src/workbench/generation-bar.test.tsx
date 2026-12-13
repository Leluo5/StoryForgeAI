// ============================================================================
// M3c-5 T10 · 生成前确认条测试
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §6.3
//
// 覆盖：
//   - 无选中条目时整条不渲染（返回 null）
//   - 挂载后请求注入包并展示条目文案（将带入：标题（类型）、…）
//   - 注入包请求失败 / 503（KNOWLEDGE_INJECTION_DISABLED）静默降级：不清空、不报错，仍显示标题
//   - 生成按钮：成功调 onGenerate + onGenerateSuccess；失败调 onGenerateStarted 并展示 role=alert
//   - 更改 / 清空 回调；超限提示「最多带入 8 条，已移除 N 条」
// ============================================================================

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ApiError } from '../api/client';
import { GenerationBar } from './generation-bar';
import type { GenerationSelectionItem } from './generation-selection';

const fetchKnowledgeInjection = vi.fn() as Mock;

vi.mock('../knowledge/knowledge-client', () => ({
  knowledgeClient: {
    fetchKnowledgeInjection: (...args: unknown[]) => fetchKnowledgeInjection(...args)
  }
}));

const WORK_ID = '33333333-3333-4333-8333-333333333333';

const SEED_ID = '11111111-1111-4111-8111-111111111111';
const MOTIVE_ID = '22222222-2222-4222-8222-222222222222';

const selection: GenerationSelectionItem[] = [
  { entry_id: SEED_ID, title: '世界观设定', entry_type: 'article' },
  { entry_id: MOTIVE_ID, title: '主角动机', entry_type: 'character' }
];

const injection = {
  refs: [
    {
      entry_id: SEED_ID,
      title: '世界观设定',
      entry_type: 'article',
      excerpt: 'excerpt',
      source: 'manual'
    }
  ],
  total_chars: 12,
  dropped_entry_ids: []
};

function renderBar(overrides: Record<string, unknown> = {}) {
  const props = {
    workId: WORK_ID,
    selection,
    rejectedCount: 0,
    onGenerate: vi.fn().mockResolvedValue(undefined),
    onOpenDrawer: vi.fn(),
    onClear: vi.fn(),
    onRemove: vi.fn(),
    onGenerateStarted: vi.fn(),
    onGenerateSuccess: vi.fn(),
    ...overrides
  };
  const view = render(<GenerationBar {...props} />);
  return { ...view, props };
}

describe('GenerationBar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchKnowledgeInjection.mockResolvedValue(injection);
  });

  it('无选中条目时整条不渲染', () => {
    const { container } = renderBar({ selection: [] });
    expect(container.querySelector('[data-testid="generation-bar"]')).toBeNull();
  });

  it('挂载后解析注入包并展示将带入条目文案', async () => {
    renderBar();
    const list = screen.getByTestId('generation-bar-list');
    // M-Rec-1 T06：逐条 chip 渲染（标题（类型）），不再用「、」拼接
    expect(screen.getByText('世界观设定（article）')).toBeInTheDocument();
    expect(screen.getByText('主角动机（character）')).toBeInTheDocument();

    await waitFor(() => expect(fetchKnowledgeInjection).toHaveBeenCalledWith(WORK_ID, [SEED_ID, MOTIVE_ID]));
    await waitFor(() => expect(screen.getByText('1 条已解析')).toBeInTheDocument());
  });

  it('chip 的移除按钮逐条触发 onRemove', async () => {
    const user = userEvent.setup();
    const { props } = renderBar();
    await user.click(screen.getByRole('button', { name: '移除 世界观设定' }));
    expect(props.onRemove).toHaveBeenCalledWith(SEED_ID);
    await user.click(screen.getByRole('button', { name: '移除 主角动机' }));
    expect(props.onRemove).toHaveBeenCalledWith(MOTIVE_ID);
  });

  it('注入包请求失败时静默降级：仍显示条目标题，不展示错误', async () => {
    fetchKnowledgeInjection.mockRejectedValue(new Error('网络异常'));
    renderBar();
    expect(screen.getByTestId('generation-bar-list')).toHaveTextContent('将带入：');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('503（KNOWLEDGE_INJECTION_DISABLED）同样静默降级', async () => {
    fetchKnowledgeInjection.mockRejectedValue(new ApiError(503, 'KNOWLEDGE_INJECTION_DISABLED', '开关关闭', {}, ''));
    renderBar();
    expect(screen.getByTestId('generation-bar-list')).toHaveTextContent('主角动机（character）');
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => expect(fetchKnowledgeInjection).toHaveBeenCalledTimes(1));
  });

  it('生成成功后清空选择；失败时保留选择并提示错误', async () => {
    const user = userEvent.setup();
    const failedGenerate = vi.fn().mockRejectedValue(new Error('任务发起失败'));
    const { props } = renderBar({ onGenerate: failedGenerate });

    await user.click(screen.getByRole('button', { name: '生成' }));
    await waitFor(() => expect(failedGenerate).toHaveBeenCalledTimes(1));
    expect(props.onGenerateStarted).toHaveBeenCalledTimes(1);
    expect(props.onGenerateSuccess).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('任务发起失败');

    // 失败后确认条仍在（保留选择便于重试）
    expect(screen.getByTestId('generation-bar')).toBeInTheDocument();
  });

  it('生成成功后调用 onGenerateSuccess', async () => {
    const user = userEvent.setup();
    const { props } = renderBar();
    await user.click(screen.getByRole('button', { name: '生成' }));
    await waitFor(() => expect(props.onGenerateSuccess).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('更改按钮带抽屉提示 title；清空按钮带 aria-label', async () => {
    const user = userEvent.setup();
    const { props } = renderBar();

    await user.click(screen.getByRole('button', { name: '更改' }));
    expect(props.onOpenDrawer).toHaveBeenCalledTimes(1);

    const clearButton = within(screen.getByTestId('generation-bar')).getByRole('button', { name: '清空待带入条目' });
    await user.click(clearButton);
    expect(props.onClear).toHaveBeenCalledTimes(1);
  });

  it('rejectedCount > 0 时提示最多带入 8 条并已移除 N 条', () => {
    renderBar({ rejectedCount: 3 });
    expect(screen.getByRole('status')).toHaveTextContent('最多带入 8 条，已移除 3 条');
  });
});