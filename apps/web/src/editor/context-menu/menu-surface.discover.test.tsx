import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { MenuGroupModel } from '../types';
import { MenuSurface } from './menu-surface';

// ───────────── M3c-14 T06：搜索无匹配提示（开关关闭时不渲染） ─────────────

const groups: MenuGroupModel[] = [
  {
    id: 'edit',
    label: '编辑',
    items: [{ id: 'edit.copy', label: '复制', available: true, hidden: false }],
  },
];

function renderSurface(showEmptyHint: boolean, query: string): void {
  render(
    <MenuSurface
      groups={groups}
      searchActive
      query={query}
      showEmptyHint={showEmptyHint}
      onQueryChange={vi.fn()}
      onClose={vi.fn()}
      onInvoke={vi.fn()}
    />
  );
}

describe('MenuSurface 搜索无匹配提示', () => {
  it('开关开启且无匹配时提示「无匹配，回车执行首项」', () => {
    renderSurface(true, '不存在的命令');
    expect(screen.getByText('无匹配，回车执行首项')).toBeInTheDocument();
  });

  it('有关键词命中时不提示', () => {
    renderSurface(true, '复制');
    expect(screen.queryByText('无匹配，回车执行首项')).toBeNull();
  });

  it('开关关闭时不提示（selection.discover 回滚口径）', () => {
    renderSurface(false, '不存在的命令');
    expect(screen.queryByText('无匹配，回车执行首项')).toBeNull();
  });
});
