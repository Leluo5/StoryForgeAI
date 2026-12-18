import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ParagraphHandleMenu } from './paragraph-handle-menu';

describe('W22 段落把手菜单', () => {
  it('按注册表顺序渲染段落组并标注耗时档位', () => {
    render(
      <ParagraphHandleMenu
        left={10}
        top={20}
        items={[
          { id: 'edit.polish', label: '润色', cost: 'medium', disabled: false, run: () => undefined },
          { id: 'edit.addTodo', label: '加待办', cost: 'short', disabled: false, run: () => undefined }
        ]}
        onClose={() => undefined}
      />
    );
    const menu = screen.getByRole('menu', { name: '段落操作' });
    expect(menu).toBeVisible();
    expect(screen.getByRole('menuitem', { name: '润色（预计耗时中）' })).toBeEnabled();
    expect(screen.getByRole('menuitem', { name: '加待办（预计耗时短）' })).toBeEnabled();
  });

  it('点击可用项先关闭菜单再执行；禁用项不执行', async () => {
    const run = vi.fn();
    const close = vi.fn();
    render(
      <ParagraphHandleMenu
        left={0}
        top={0}
        items={[
          { id: 'edit.polish', label: '润色', cost: 'medium', disabled: false, run },
          { id: 'edit.rewrite', label: '改写', cost: 'medium', disabled: true, run }
        ]}
        onClose={close}
      />
    );
    await userEvent.click(screen.getByRole('menuitem', { name: /润色/ }));
    expect(close).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('menuitem', { name: /改写/ }));
    expect(run).toHaveBeenCalledTimes(1);
  });
});
