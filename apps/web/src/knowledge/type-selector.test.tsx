import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { KNOWLEDGE_TYPE_GROUPS } from '@storyforge/contracts';
import { TypeSelector, KNOWLEDGE_TYPE_OPTIONS } from './type-selector';

describe('TypeSelector · R11 11 类分组', () => {
  it('renders auto plus the eleven entry types as radio options', () => {
    render(<TypeSelector value="auto" onChange={() => {}} />);
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(KNOWLEDGE_TYPE_OPTIONS.length);
    expect(KNOWLEDGE_TYPE_OPTIONS).toHaveLength(12); // 自动 + 11 类
    expect(radios.map((r) => r.textContent)).toEqual([
      '自动',
      '文章',
      '论文',
      '小说',
      '灵感',
      '设定集',
      '角色档案',
      '情节模板',
      '对标作品',
      '写作技法',
      '读者反馈',
      '时间线'
    ]);
  });

  it('renders group titles for core and extension groups', () => {
    render(<TypeSelector value="auto" onChange={() => {}} />);
    expect(screen.getAllByText('核心类型')).toHaveLength(1);
    // 扩展组按 P0/P1/P2 分三段，标题重复出现
    const extensionTitles = screen.getAllByText(/^扩展类型/);
    expect(extensionTitles.length).toBe(
      (KNOWLEDGE_TYPE_GROUPS as readonly { key: string }[]).filter((g) => g.key === 'extension').length
    );
  });

  it('extension group titles carry the priority marker', () => {
    render(<TypeSelector value="auto" onChange={() => {}} />);
    expect(screen.getAllByText(/· P0/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/· P2/).length).toBeGreaterThan(0);
  });

  it('enumeration order matches KNOWLEDGE_TYPE_GROUPS (core first, extension P0→P2)', () => {
    const ordered = (KNOWLEDGE_TYPE_GROUPS as readonly { types: readonly string[] }[])
      .flatMap((g) => [...g.types]);
    expect(ordered).toHaveLength(11);
    expect(ordered[0]).toBe('article');
    expect(ordered.at(-1)).toBe('timeline');
    // 组件选项顺序与分组顺序一致（自动除外）
    expect(KNOWLEDGE_TYPE_OPTIONS.slice(1).map((o) => o.value)).toEqual(ordered);
  });

  it('marks the selected option with aria-checked', () => {
    render(<TypeSelector value="paper" onChange={() => {}} />);
    expect(screen.getByRole('radio', { name: '论文' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: '自动' })).toHaveAttribute('aria-checked', 'false');
  });

  it('reports the chosen type on click (setting / character)', async () => {
    const onChange = vi.fn();
    render(<TypeSelector value="auto" onChange={onChange} />);
    await userEvent.click(screen.getByRole('radio', { name: '设定集' }));
    expect(onChange).toHaveBeenCalledWith('setting');
    await userEvent.click(screen.getByRole('radio', { name: '角色档案' }));
    expect(onChange).toHaveBeenCalledWith('character');
  });

  it('is disabled when disabled is true', () => {
    render(<TypeSelector value="auto" onChange={() => {}} disabled />);
    expect(screen.getByRole('radio', { name: '自动' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: '时间线' })).toBeDisabled();
  });
});