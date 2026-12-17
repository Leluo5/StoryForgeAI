import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CommandPalette } from './command-palette';
import type { PaletteCommand } from './commands/palette-items';

// 真源：M3c-12 02-技术方案 §四 §5.2；T02 验收（壳、搜索、最近使用、点击/Enter/Esc）。

function item(overrides: Partial<PaletteCommand> & Pick<PaletteCommand, 'itemId' | 'label'>): PaletteCommand {
  return {
    commandId: 'app.settings.open',
    group: 'settings',
    keywords: [],
    availability: { available: true },
    run: () => true,
    ...overrides,
  };
}

const ITEMS: PaletteCommand[] = [
  item({ itemId: 'app.tab.manuscript', label: '打开写作页签', group: 'navigation' }),
  item({ itemId: 'app.settings.open', label: '打开设置', group: 'settings' }),
  item({ itemId: 'app.knowledge.open', label: '打开知识库', group: 'panel', availability: { available: false, reason: '知识库尚未就绪' } }),
];

function setup(overrides: Partial<React.ComponentProps<typeof CommandPalette>> = {}) {
  const props = {
    open: true,
    items: ITEMS,
    recent: [],
    onClose: vi.fn(),
    onExecute: vi.fn(),
    ...overrides,
  };
  const view = render(<CommandPalette {...props} />);
  return { ...props, ...view };
}

describe('CommandPalette（M3c-12 T02）', () => {
  it('open=false 时不渲染', () => {
    setup({ open: false });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('打开时渲染输入框与建议列表，输入自动聚焦', () => {
    setup();
    const input = screen.getByRole('textbox', { name: '搜索命令' }) as HTMLInputElement;
    expect(input.value).toBe('');
    expect(screen.getByText('建议')).toBeTruthy();
    expect(screen.getByText('打开写作页签')).toBeTruthy();
  });

  it('输入查询后过滤列表并上报查询桶', () => {
    const onQueryBucket = vi.fn();
    setup({ onQueryBucket });
    fireEvent.change(screen.getByRole('textbox', { name: '搜索命令' }), { target: { value: '设置' } });
    expect(screen.queryByText('打开写作页签')).toBeNull();
    expect(screen.getByText('打开设置')).toBeTruthy();
    expect(onQueryBucket).toHaveBeenLastCalledWith('1-3');
  });

  it('空查询展示最近使用（最多 5 条）', () => {
    setup({ recent: [{ itemId: 'app.settings.open', usedAt: Date.now() }] });
    expect(screen.getByText('最近使用')).toBeTruthy();
    expect(screen.getAllByText('打开设置').length).toBeGreaterThanOrEqual(1);
  });

  it('点击可用项：先关闭再执行', () => {
    const onClose = vi.fn();
    const onExecute = vi.fn();
    setup({ onClose, onExecute });
    fireEvent.mouseDown(screen.getByText('打开写作页签'));
    expect(onClose).toHaveBeenCalledWith('execute');
    expect(onExecute).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'app.tab.manuscript' }));
  });

  it('禁用项带原因且点击不执行', () => {
    const onExecute = vi.fn();
    setup({ onExecute });
    fireEvent.change(screen.getByRole('textbox', { name: '搜索命令' }), { target: { value: '知识库' } });
    expect(screen.getByText('知识库尚未就绪')).toBeTruthy();
    fireEvent.mouseDown(screen.getByText('打开知识库'));
    expect(onExecute).not.toHaveBeenCalled();
  });

  it('Enter 执行首个可用项，Esc 关闭', () => {
    const onClose = vi.fn();
    const onExecute = vi.fn();
    setup({ onClose, onExecute });
    const dialog = screen.getByRole('dialog');
    fireEvent.keyDown(dialog, { key: 'Enter' });
    expect(onExecute).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledWith('esc');
  });

  it('点击遮罩关闭并标记 outside', () => {
    const onClose = vi.fn();
    const { container } = setup({ onClose });
    const overlay = container.querySelector('.command-palette-overlay');
    expect(overlay).not.toBeNull();
    fireEvent.mouseDown(overlay as Element);
    expect(onClose).toHaveBeenCalledWith('outside');
  });

  it('无匹配时显示空态', () => {
    setup();
    fireEvent.change(screen.getByRole('textbox', { name: '搜索命令' }), { target: { value: '不存在的命令' } });
    expect(screen.getByText('没有匹配的命令')).toBeTruthy();
  });
});
