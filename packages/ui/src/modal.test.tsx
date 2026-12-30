import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Modal } from './modal';

describe('Modal', () => {
  it('open=false 不渲染', () => {
    render(<Modal open={false} onClose={() => undefined} title="标题">内容</Modal>);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('open=true 渲染 dialog 与 aria 属性', () => {
    render(<Modal open onClose={() => undefined} title="删除确认">确定要删除吗？</Modal>);
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    // W3 T5：可访问名统一经 aria-labelledby 关联标题（string 与 ReactNode 标题一致）
    expect(dialog).toHaveAttribute('aria-labelledby');
    expect(screen.getByRole('dialog', { name: '删除确认' })).toBe(dialog);
    expect(screen.getByText('确定要删除吗？')).toBeInTheDocument();
  });

  it('title 为 ReactNode 时同样有可访问名（aria-labelledby 关联）', () => {
    render(
      <Modal open onClose={() => undefined} title={<span>编辑 <b>角色</b></span>}>内容</Modal>,
    );
    expect(screen.getByRole('dialog')).toHaveAccessibleName('编辑 角色');
  });

  it('Esc 键触发 onClose', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Modal open onClose={onClose} title="标题">内容</Modal>);
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('点击遮罩触发 onClose（maskClosable）', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Modal open onClose={onClose} title="标题">内容</Modal>);
    await user.click(document.querySelector('.sf-modal-overlay')!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('点击弹窗内部不触发 onClose（stopPropagation）', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Modal open onClose={onClose} title="标题">内容</Modal>);
    await user.click(document.querySelector('.sf-modal__body')!);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('closable=false 不渲染关闭按钮', () => {
    render(<Modal open onClose={() => undefined} title="标题" closable={false}>内容</Modal>);
    expect(screen.queryByRole('button', { name: '关闭' })).not.toBeInTheDocument();
  });

  it('点击关闭按钮触发 onClose', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Modal open onClose={onClose} title="标题">内容</Modal>);
    await user.click(screen.getByRole('button', { name: '关闭' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('footer 渲染在弹窗底部', () => {
    render(<Modal open onClose={() => undefined} title="标题" footer={<button>确定</button>}>内容</Modal>);
    expect(screen.getByRole('button', { name: '确定' })).toBeInTheDocument();
  });

  // ---- 焦点管理（WAI-ARIA dialog 模式，TDD 新增行为）----

  it('打开时将焦点移动到弹窗内第一个可聚焦元素（DOM 顺序：关闭按钮）', async () => {
    render(
      <Modal open onClose={() => undefined} title="编辑" footer={<button>保存</button>}>内容</Modal>,
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '关闭' }));
    });
  });

  it('焦点陷阱：Tab 在弹窗内循环，不会移出', async () => {
    const user = userEvent.setup();
    render(
      <Modal open onClose={() => undefined} title="表单" closable={false}>
        <input aria-label="姓名" />
        <button>提交</button>
      </Modal>,
    );
    const input = screen.getByLabelText('姓名');
    const submit = screen.getByRole('button', { name: '提交' });
    await waitFor(() => expect(document.activeElement).toBe(input));
    await user.tab();
    expect(document.activeElement).toBe(submit);
    await user.tab();
    // 循环回第一个可聚焦元素
    expect(document.activeElement).toBe(input);
  });

  it('重渲染不重复抢焦点：内联 onClose + 输入 setState 后焦点保持在输入框，多字符不丢', async () => {
    const user = userEvent.setup();
    function Harness() {
      const [v, setV] = React.useState('');
      return (
        <Modal open onClose={() => undefined} title="新建作品" footer={<button>创建</button>}>
          <label htmlFor="work-title">作品名称</label>
          <input id="work-title" value={v} onChange={(e) => setV(e.target.value)} />
        </Modal>
      );
    }
    render(<Harness />);
    const input = screen.getByLabelText('作品名称');
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());
    input.focus();
    // 每个字符触发 setState 重渲染；内联 onClose（每渲染新引用）不得把焦点
    // 抢回首个可聚焦元素，否则真实场景下第二个字符起全部丢失
    await user.type(input, '星河');
    expect(input).toHaveValue('星河');
    expect(document.activeElement).toBe(input);
  });

  it('关闭后焦点归还到触发元素', async () => {
    const user = userEvent.setup();
    function Harness() {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>打开</button>
          <Modal open={open} onClose={() => setOpen(false)} title="标题">内容</Modal>
        </>
      );
    }
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: '打开' });
    await user.click(trigger);
    const dialog = screen.getByRole('dialog');
    await waitFor(() => expect(dialog).toBeInTheDocument());
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(document.activeElement).toBe(trigger);
    });
  });
});
