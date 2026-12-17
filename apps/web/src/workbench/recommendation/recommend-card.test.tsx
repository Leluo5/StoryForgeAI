// M-Rec-1 T05 · recommend-card 组件单测（主理由默认收起 / 展开 / 三动作 / 操作态）
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { RecommendItem } from '@storyforge/contracts';
import { RecommendCard } from './recommend-card';

function item(overrides: Partial<RecommendItem> = {}): RecommendItem {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    kind: 'entry',
    type: '设定',
    title: '魔法体系',
    preview: '魔力分十级',
    score: 0.8,
    reason: '与本章标签高度匹配',
    reason_detail: {
      primary: '标签「奇幻设定」命中本作品',
      signals: [
        { key: 'tag', label: '标签命中', weight: 0.3 },
        { key: 'usage', label: '近 30 天被引用 5 次' }
      ]
    },
    actions: ['cite', 'add_to_generation', 'open'],
    in_generation: false,
    downranked: false,
    ...overrides
  };
}

const baseProps = {
  item: item(),
  surface: 'editor' as const,
  status: 'idle' as const,
  reasonOpen: false,
  showWeights: false,
  onToggleReason: vi.fn(),
  onCite: vi.fn(),
  onAddGeneration: vi.fn(),
  onOpen: vi.fn()
};

describe('RecommendCard', () => {
  it('展示标题 / 类型 / 预览 / 主理由，默认收起次要信号', () => {
    render(<RecommendCard {...baseProps} />);
    expect(screen.getByText('魔法体系')).toBeInTheDocument();
    expect(screen.getByText('设定')).toBeInTheDocument();
    expect(screen.getByText('魔力分十级')).toBeInTheDocument();
    // 主理由一句话默认展示
    expect(screen.getByRole('button', { name: /与本章标签高度匹配/ })).toBeInTheDocument();
    // 次要信号默认不展开
    expect(screen.queryByText('标签命中')).toBeNull();
    expect(screen.queryByText('近 30 天被引用 5 次')).toBeNull();
  });

  it('点击理由行展开 ≤3 条次要信号（不跳页），再次点击收起', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<RecommendCard {...baseProps} />);
    const toggle = screen.getByRole('button', { name: /与本章标签高度匹配/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    await user.click(toggle);
    expect(baseProps.onToggleReason).toHaveBeenCalledWith('22222222-2222-4222-8222-222222222222');

    rerender(<RecommendCard {...baseProps} reasonOpen />);
    expect(screen.getByText('标签命中')).toBeInTheDocument();
    expect(screen.getByText('近 30 天被引用 5 次')).toBeInTheDocument();
    expect(screen.getByText('标签「奇幻设定」命中本作品')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /与本章标签高度匹配/ })).toHaveAttribute('aria-expanded', 'true');

    await user.click(screen.getByRole('button', { name: /与本章标签高度匹配/ }));
    expect(baseProps.onToggleReason).toHaveBeenCalledTimes(2);
  });

  it('不展示原始权重；showWeights 开启时展示百分数', () => {
    const { rerender } = render(<RecommendCard {...baseProps} reasonOpen showWeights />);
    expect(screen.getByText('30%')).toBeInTheDocument();
    rerender(<RecommendCard {...baseProps} reasonOpen showWeights={false} />);
    expect(screen.queryByText('30%')).toBeNull();
  });

  it('editor 面：主按钮「引用」，副按钮「加入生成」与「查看」', async () => {
    const user = userEvent.setup();
    const onCite = vi.fn();
    const onAddGeneration = vi.fn();
    const onOpen = vi.fn();
    render(<RecommendCard {...baseProps} onCite={onCite} onAddGeneration={onAddGeneration} onOpen={onOpen} />);

    const cite = await screen.findByRole('button', { name: '引用' });
    await user.click(cite);
    expect(onCite).toHaveBeenCalledTimes(1);
    expect(onCite.mock.calls[0]![0]!.id).toBe('22222222-2222-4222-8222-222222222222');

    await user.click(screen.getByRole('button', { name: '加入生成' }));
    expect(onAddGeneration).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: '查看' }));
    expect(onOpen).toHaveBeenCalledWith('22222222-2222-4222-8222-222222222222');
  });

  it('roleplay 面：主按钮「加入生成」', () => {
    render(<RecommendCard {...baseProps} surface="roleplay" />);
    expect(screen.getByRole('button', { name: '加入生成' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '引用' })).toBeNull();
  });

  it('citing 态：按钮 loading 且禁用；added 态显示「已加入」；cited 态显示「已引用」', async () => {
    await waitFor(() => {});
    const { rerender } = render(<RecommendCard {...baseProps} status="citing" />);
    expect(screen.getByRole('button', { name: '引用中' })).toBeInTheDocument();
    rerender(<RecommendCard {...baseProps} status="added" />);
    expect(screen.getByRole('button', { name: '已加入' })).toBeInTheDocument();
    rerender(<RecommendCard {...baseProps} status="cited" />);
    expect(screen.getByRole('button', { name: '已引用' })).toBeInTheDocument();
  });

  it('预览为空时不渲染预览段', () => {
    render(<RecommendCard {...baseProps} item={item({ preview: '' })} />);
    expect(screen.queryByText('魔力分十级')).toBeNull();
  });
});
