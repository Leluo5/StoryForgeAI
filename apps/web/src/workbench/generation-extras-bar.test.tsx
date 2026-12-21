// 生成前确认条单测：计数、清空、空态不渲染（右栏五级优先级 ②）
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { GenerationExtrasBar } from './generation-extras-bar';
import { generationExtrasStore } from './recommendation/generation-extras-store';

beforeEach(() => {
  generationExtrasStore.dispatch({ type: 'CLEAR' });
});

describe('GenerationExtrasBar', () => {
  it('无已加入条目时不渲染（⑤ 空态优先）', () => {
    render(<GenerationExtrasBar />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('加入角色后显示条数，清空后隐藏', async () => {
    render(<GenerationExtrasBar />);
    act(() => generationExtrasStore.dispatch({ type: 'ADD_FOCUS', id: 'character-1', label: '林砚' }));
    const bar = await screen.findByRole('status', { name: '已加入生成 1 条' });
    expect(bar).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: '清空' }));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
