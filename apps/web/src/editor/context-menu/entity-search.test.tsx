import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { SelectionCharacterEntry } from '@storyforge/contracts';
import { characterSearchOptions } from '../commands/entity';
import type { EntitySearchModel, MenuItemModel } from '../types';
import { EntitySearchSurface, entitySearchCountLabel } from './entity-search';

// ───────────── D-2=C 实体子菜单「搜索优先」面板 ─────────────
// 覆盖：>50 候选项的过滤命中（名字 / 别名 / 身份）、无命中空态、
// 键盘 ↑/↓ + Enter、Esc / ← 返回、读屏（aria-activedescendant + 命中数量播报）。

const character = (name: string, identity: string | null, aliases: string[] = []): SelectionCharacterEntry => ({
  id: crypto.randomUUID(),
  name,
  identity,
  aliases,
  last_appearance: null
});

/** 与 entity.test 同口径：第 57 名带别名、每 10 名带身份 */
function roster(count: number): SelectionCharacterEntry[] {
  return Array.from({ length: count }, (_, index) =>
    character(
      `角色${String(index + 1).padStart(2, '0')}`,
      index % 10 === 0 ? '掌门' : null,
      index === 56 ? ['策老'] : []
    )
  );
}

function makeModel(count = 60): { model: EntitySearchModel; entries: SelectionCharacterEntry[] } {
  const entries = roster(count);
  return {
    entries,
    model: {
      label: '搜索角色',
      emptyLabel: '未找到匹配角色',
      parentId: 'character.card',
      options: characterSearchOptions(entries)
    }
  };
}

function renderSurface(model: EntitySearchModel) {
  const onInvoke = vi.fn<(item: MenuItemModel) => void>();
  const onBack = vi.fn();
  const onClose = vi.fn();
  render(<EntitySearchSurface model={model} onInvoke={onInvoke} onBack={onBack} onClose={onClose} />);
  return { onInvoke, onBack, onClose, input: screen.getByRole('searchbox', { name: '搜索角色' }) };
}

describe('D-2=C 实体子菜单搜索面板', () => {
  it('进入即列出全量候选（>50）并播报命中数量', () => {
    const { model } = makeModel();
    renderSurface(model);

    expect(screen.getByRole('listbox', { name: '搜索角色' })).toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(60);
    expect(screen.getByRole('status')).toHaveTextContent(entitySearchCountLabel(60));
    // 首项为当前高亮，读屏经 aria-activedescendant 读出条目；命中数量经 aria-describedby 随输入框读出
    const input = screen.getByRole('searchbox', { name: '搜索角色' });
    expect(input).toHaveAccessibleDescription(entitySearchCountLabel(60));
    expect(input).toHaveAttribute('aria-activedescendant', screen.getAllByRole('option')[0]!.id);
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');
  });

  it('本地过滤：按别名 / 身份命中，命中数量随输入更新', async () => {
    const user = userEvent.setup();
    const { entries, model } = makeModel();
    const { input } = renderSurface(model);

    await user.type(input, '策老');
    expect(screen.getAllByRole('option')).toHaveLength(1);
    expect(screen.getByRole('option')).toHaveTextContent('角色57');
    expect(screen.getByRole('status')).toHaveTextContent(entitySearchCountLabel(1));
    expect(entries[56]!.aliases).toEqual(['策老']);

    await user.clear(input);
    await user.type(input, '掌门');
    expect(screen.getAllByRole('option')).toHaveLength(6);
    expect(screen.getByRole('status')).toHaveTextContent(entitySearchCountLabel(6));

    await user.clear(input);
    await user.type(input, '角色57');
    expect(screen.getAllByRole('option')).toHaveLength(1);
  });

  it('无命中：给出明确空态，不保留旧列表', async () => {
    const user = userEvent.setup();
    const { model } = makeModel();
    const { input } = renderSurface(model);

    await user.type(input, '查无此人');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByRole('status')).toHaveTextContent('未找到匹配角色');
    expect(input).not.toHaveAttribute('aria-activedescendant');
  });

  it('键盘：↓/↑ 移动高亮，Enter 确认携带 entityId', async () => {
    const user = userEvent.setup();
    const { entries, model } = makeModel();
    const { onInvoke, input } = renderSurface(model);

    await user.type(input, '掌门');
    // 6 个命中：高亮停在首个（角色01）
    await user.keyboard('{ArrowDown}{ArrowDown}');
    const options = screen.getAllByRole('option');
    expect(options[2]).toHaveAttribute('aria-selected', 'true');
    expect(input).toHaveAttribute('aria-activedescendant', options[2]!.id);

    await user.keyboard('{ArrowUp}');
    expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');

    await user.keyboard('{ArrowDown}{Enter}');
    expect(onInvoke).toHaveBeenCalledTimes(1);
    expect(onInvoke).toHaveBeenCalledWith({
      id: `character.card:${entries[20]!.id}`,
      label: '角色21 · 掌门',
      available: true,
      hidden: false,
      parentId: 'character.card',
      entityId: entries[20]!.id
    });
  });

  it('键盘：首项 ↑ 循环到末项', async () => {
    const user = userEvent.setup();
    const { model } = makeModel();
    const { input } = renderSurface(model);

    await user.keyboard('{ArrowUp}');
    const options = screen.getAllByRole('option');
    expect(options[options.length - 1]).toHaveAttribute('aria-selected', 'true');
  });

  it('Esc / ← 返回候选列表，Tab 关闭菜单', async () => {
    const user = userEvent.setup();
    const { model } = makeModel();
    const { onBack, onClose, input } = renderSurface(model);

    await user.keyboard('{Escape}');
    expect(onBack).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(input, { key: 'ArrowLeft' });
    expect(onBack).toHaveBeenCalledTimes(2);

    fireEvent.keyDown(input, { key: 'Tab' });
    expect(onClose).toHaveBeenCalledWith('tab');
  });

  it('输入法组合中回车不触发选中（中文上屏）', async () => {
    const user = userEvent.setup();
    const { model } = makeModel();
    const { onInvoke, input } = renderSurface(model);

    await user.type(input, '策老');
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(onInvoke).not.toHaveBeenCalled();
  });
});

/** T1.5 大索引夹具：120 个角色，前 30 名共用「云隐」前缀（前缀命中 30） */
function largeRoster(): SelectionCharacterEntry[] {
  const clan = Array.from({ length: 30 }, (_, index) =>
    character(`云隐${String(index + 1).padStart(2, '0')}`, index % 3 === 0 ? '云隐弟子' : null)
  );
  const rest = Array.from({ length: 90 }, (_, index) => character(`散修${String(index + 1).padStart(2, '0')}`, null));
  return [...clan, ...rest];
}

function makeLargeModel(): { model: EntitySearchModel; entries: SelectionCharacterEntry[] } {
  const entries = largeRoster();
  return {
    entries,
    model: {
      label: '搜索角色',
      emptyLabel: '未找到匹配角色',
      parentId: 'character.card',
      options: characterSearchOptions(entries)
    }
  };
}

describe('T1.5 120 角色：菜单内搜索定位', () => {
  it('进入即播报全量 120 命中，DOM 按窗口渲染（P1-13）；前缀过滤命中 30 个', async () => {
    const user = userEvent.setup();
    const { model } = makeLargeModel();
    const { input } = renderSurface(model);

    // P1-13 窗口化：120 > 阈值 60 时 DOM 只渲染可视窗口 ± overscan（远小于 120 行），
    // 全量命中信息由 role=status 播报承载（原验收点「列全量 120 条」的读屏等价物）
    expect(screen.getByRole('status')).toHaveTextContent(entitySearchCountLabel(120));
    expect(screen.getAllByRole('option').length).toBeLessThanOrEqual(40);
    expect(screen.getAllByRole('option').length).toBeGreaterThan(0);

    // 前缀过滤命中 30 ≤ 阈值：回到全量渲染
    await user.type(input, '云隐');
    expect(screen.getAllByRole('option')).toHaveLength(30);
    expect(screen.getByRole('status')).toHaveTextContent(entitySearchCountLabel(30));
  });

  it('前缀命中 30 个：↓ 定位第 7 个命中并回车打开正确角色（第 6 名及以后）', async () => {
    const user = userEvent.setup();
    const { entries, model } = makeLargeModel();
    const { onInvoke, input } = renderSurface(model);

    await user.type(input, '云隐');
    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}');
    const options = screen.getAllByRole('option');
    expect(options[6]).toHaveAttribute('aria-selected', 'true');
    expect(input).toHaveAttribute('aria-activedescendant', options[6]!.id);

    await user.keyboard('{Enter}');
    expect(onInvoke).toHaveBeenCalledWith({
      id: `character.card:${entries[6]!.id}`,
      label: '云隐07 · 云隐弟子',
      available: true,
      hidden: false,
      parentId: 'character.card',
      entityId: entries[6]!.id
    });
  });

  it('前缀命中 30 个：End 跳到末个命中并回车打开', async () => {
    const user = userEvent.setup();
    const { entries, model } = makeLargeModel();
    const { onInvoke, input } = renderSurface(model);

    await user.type(input, '云隐');
    await user.keyboard('{End}{Enter}');
    expect(onInvoke).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: entries[29]!.id, label: '云隐30' })
    );
  });

  it('无命中仍给空态：120 条索引下不清空为静默回退', async () => {
    const user = userEvent.setup();
    const { model } = makeLargeModel();
    const { onInvoke, input } = renderSurface(model);

    await user.type(input, '查无此人');
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByRole('status')).toHaveTextContent('未找到匹配角色');
    await user.keyboard('{Enter}');
    expect(onInvoke).not.toHaveBeenCalled();
  });

  it('P1-13 窗口化：300 命中时 DOM 行数受窗口限制，End 键扩窗到末行并回车打开', async () => {
    const user = userEvent.setup();
    const entries = Array.from({ length: 300 }, (_, index) =>
      character(`角色${String(index + 1).padStart(3, '0')}`, null, [])
    );
    const model: EntitySearchModel = {
      label: '搜索角色',
      emptyLabel: '未找到匹配角色',
      parentId: 'character.card',
      options: characterSearchOptions(entries)
    };
    const { onInvoke, input } = renderSurface(model);

    await user.type(input, '角色');
    const rendered = screen.getAllByRole('option');
    expect(rendered.length).toBeGreaterThan(0);
    expect(rendered.length).toBeLessThanOrEqual(40);
    expect(screen.getByRole('status')).toHaveTextContent(entitySearchCountLabel(300));

    await user.keyboard('{End}');
    await waitFor(() => {
      const last = screen.getAllByRole('option').at(-1);
      expect(last).toHaveAttribute('aria-selected', 'true');
      expect(last).toHaveTextContent('角色300');
    });
    expect(input).toHaveAttribute(
      'aria-activedescendant',
      screen.getAllByRole('option').at(-1)!.id
    );

    await user.keyboard('{Enter}');
    expect(onInvoke).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: entries[299]!.id, label: '角色300' })
    );
  });

  it('P1-13 阈值以下不窗口化：命中数 ≤ 阈值时全量渲染（小菜单 DOM 与改造前一致）', () => {
    const { model } = makeModel();
    renderSurface(model);
    // makeModel 默认 60 = 阈值：不触发窗口化，全量渲染
    expect(screen.getAllByRole('option')).toHaveLength(60);
    expect(screen.getByRole('listbox', { name: '搜索角色' })).not.toHaveClass('is-virtual');
  });
});
