import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
    const input = screen.getByRole('combobox', { name: '搜索命令' }) as HTMLInputElement;
    expect(input.value).toBe('');
    expect(screen.getByText('建议')).toBeTruthy();
    expect(screen.getByText('打开写作页签')).toBeTruthy();
  });

  it('输入查询后过滤列表并上报查询桶', () => {
    const onQueryBucket = vi.fn();
    setup({ onQueryBucket });
    fireEvent.change(screen.getByRole('combobox', { name: '搜索命令' }), { target: { value: '设置' } });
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
    fireEvent.change(screen.getByRole('combobox', { name: '搜索命令' }), { target: { value: '知识库' } });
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
    fireEvent.change(screen.getByRole('combobox', { name: '搜索命令' }), { target: { value: '不存在的命令' } });
    // 空态 + aria-live 各播报一次
    expect(screen.getAllByText('没有匹配的命令').length).toBeGreaterThan(0);
  });
});

describe('CommandPalette 键盘与 a11y（M3c-12 T05）', () => {
  function activeOption(): string | null {
    const dialog = screen.getByRole('dialog');
    const input = within(dialog).getByRole('combobox', { name: '搜索命令' });
    const id = input.getAttribute('aria-activedescendant');
    return id ? document.getElementById(id)?.textContent ?? null : null;
  }

  it('↑↓/Home/End 移动高亮并维护 aria-activedescendant', () => {
    setup();
    const dialog = screen.getByRole('dialog');
    expect(activeOption()).toContain('打开写作页签');

    fireEvent.keyDown(dialog, { key: 'ArrowDown' });
    expect(activeOption()).toContain('打开知识库');

    fireEvent.keyDown(dialog, { key: 'End' });
    expect(activeOption()).toContain('打开设置');

    fireEvent.keyDown(dialog, { key: 'Home' });
    expect(activeOption()).toContain('打开写作页签');

    // 边界钳制：首项再向上仍停留首项
    fireEvent.keyDown(dialog, { key: 'ArrowUp' });
    expect(activeOption()).toContain('打开写作页签');
  });

  it('高亮项标记 aria-selected，禁用项标记 aria-disabled 与原因', () => {
    setup();
    fireEvent.change(screen.getByRole('combobox', { name: '搜索命令' }), { target: { value: '知识库' } });
    const option = screen.getByRole('option', { name: /打开知识库/ });
    expect(option).toHaveAttribute('aria-disabled', 'true');
    expect(option).toHaveAttribute('aria-selected', 'true');
  });

  it('Enter 执行高亮项（键盘导航后）', () => {
    const onExecute = vi.fn();
    setup({ onExecute });
    const dialog = screen.getByRole('dialog');
    fireEvent.keyDown(dialog, { key: 'ArrowDown' });
    fireEvent.keyDown(dialog, { key: 'ArrowDown' });
    fireEvent.keyDown(dialog, { key: 'Enter' });
    expect(onExecute).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'app.settings.open' }));
  });

  it('IME 组合中 Enter 不误执行', () => {
    const onExecute = vi.fn();
    setup({ onExecute });
    const dialog = screen.getByRole('dialog');
    fireEvent.keyDown(dialog, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(dialog, { key: 'Enter', keyCode: 229 });
    expect(onExecute).not.toHaveBeenCalled();
  });

  it('Tab 焦点陷阱：不逃逸出面板，焦点留在搜索框', () => {
    setup();
    const input = screen.getByRole('combobox', { name: '搜索命令' });
    input.focus();
    const event = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    fireEvent(screen.getByRole('dialog'), event);
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);
  });

  it('关闭后焦点归还触发元素', async () => {
    const onClose = vi.fn();
    const view = render(<button type="button">触发入口</button>);
    const trigger = screen.getByRole('button', { name: '触发入口' });
    trigger.focus();
    view.rerender(<><button type="button">触发入口</button><CommandPalette open items={ITEMS} onClose={onClose} onExecute={vi.fn()} /></>);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledWith('esc');
    // 焦点归还延后到关闭之后（下一帧），避免弹层卸载/同帧 DOM 重建把焦点冲掉
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('aria-live 播报高亮项与结果数', () => {
    setup();
    const live = screen.getByRole('dialog').querySelector('[aria-live="polite"]');
    expect(live?.textContent).toContain('打开写作页签');
    expect(live?.textContent).toContain('共 3 项');
  });
});
