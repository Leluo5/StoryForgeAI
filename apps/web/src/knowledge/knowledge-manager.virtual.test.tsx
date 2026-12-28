// ============================================================================
// 知识库管理页 · 规模交互（F-04 / F-05，T2.1–T2.3，D-3=B）
// 覆盖：500 条首屏节点数上限、滚动到末条可选中、j/k 键序与边界、
//       输入类元素内不导航、Esc 清除选中、关闭虚拟化时 DOM 与改造前一致。
// ============================================================================

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { KnowledgeManager } from './knowledge-manager';
import { knowledgeClient } from './knowledge-client';
import {
  KNOWLEDGE_CARD_ROW_HEIGHT,
  KNOWLEDGE_LIST_FALLBACK_VIEWPORT,
  KNOWLEDGE_LIST_OVERSCAN,
  KNOWLEDGE_LIST_VIRTUALIZATION_KEY
} from './knowledge-list-virtual';
import type { KnowledgeEntrySummary } from '@storyforge/contracts';

vi.mock('../works/writing-client', () => ({
  listWorks: vi.fn()
}));

vi.mock('./knowledge-client', () => ({
  knowledgeClient: {
    listTags: vi.fn(),
    listEntries: vi.fn(),
    fetchEntry: vi.fn(),
    listRefs: vi.fn(),
    listJobs: vi.fn(),
    fetchSettings: vi.fn()
  }
}));

const listTags = knowledgeClient.listTags as ReturnType<typeof vi.fn>;
const listEntries = knowledgeClient.listEntries as ReturnType<typeof vi.fn>;
const listRefs = knowledgeClient.listRefs as ReturnType<typeof vi.fn>;
const fetchEntry = knowledgeClient.fetchEntry as ReturnType<typeof vi.fn>;

function summary(id: string, title: string): KnowledgeEntrySummary {
  return {
    kind: 'entry',
    id,
    entry_type: 'article',
    title,
    excerpt: `摘要 ${title}`,
    tags: [],
    structure_status: 'ready',
    favorite: false,
    pinned: false,
    created_at: '2026-11-24T00:00:00.000Z',
    updated_at: '2026-11-24T00:00:00.000Z',
    type_source: 'manual'
  };
}

function detail(id: string, title: string): Record<string, unknown> {
  return {
    ...summary(id, title),
    original_text: '正文',
    structured: null,
    outline: null,
    version: 1,
    content_hash: 'h'
  };
}

function entries(count: number): KnowledgeEntrySummary[] {
  return Array.from({ length: count }, (_, index) => summary(`e${index + 1}`, `条目 ${index + 1}`));
}

function renderManager(): { container: HTMLElement } {
  return render(
    <MemoryRouter>
      <KnowledgeManager />
    </MemoryRouter>
  );
}

function cards(container: HTMLElement): Element[] {
  return [...container.querySelectorAll('.kb-mgr__card')];
}

function listRegion(): HTMLElement {
  return screen.getByRole('group', { name: '知识条目列表' });
}

function statusText(): string {
  const status = screen.queryAllByRole('status').find((node) => node.textContent?.startsWith('第 '));
  return status?.textContent ?? '';
}

describe('KnowledgeManager · 规模交互（F-04 / F-05）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.removeItem(KNOWLEDGE_LIST_VIRTUALIZATION_KEY);
    localStorage.removeItem('knowledge-refs');
    localStorage.removeItem('knowledge.preview');
    listTags.mockResolvedValue([]);
    listRefs.mockResolvedValue([]);
    fetchEntry.mockImplementation(async (id: string) => detail(id, `条目 ${String(id).slice(1)}`));
  });

  it('500 条时首批只渲染窗口内节点，选中态与 data-entry-id 锚点保留', async () => {
    listEntries.mockResolvedValue({ items: entries(500), next_cursor: null, total: 500 });
    const { container } = renderManager();
    await screen.findByText('条目 1');

    const expected = 4 + KNOWLEDGE_LIST_OVERSCAN;
    expect(cards(container).length).toBeLessThanOrEqual(expected);
    expect(container.querySelector('[data-entry-id="e1"]')).not.toBeNull();
    expect(screen.getByText('已加载全部 500 条')).toBeInTheDocument();
  });

  it('滚动到末条后可选中末条并加载详情', async () => {
    listEntries.mockResolvedValue({ items: entries(500), next_cursor: null, total: 500 });
    const { container } = renderManager();
    await screen.findByText('条目 1');

    const scroller = container.querySelector('.kb-mgr__cards') as HTMLElement;
    const rowHeight = KNOWLEDGE_CARD_ROW_HEIGHT.comfortable;
    scroller.scrollTop = rowHeight * 499;
    fireEvent.scroll(scroller);

    const last = await screen.findByText('条目 500');
    fireEvent.click(last);
    await waitFor(() => expect(fetchEntry).toHaveBeenCalledWith('e500'));
    expect(container.querySelector('[data-entry-id="e500"]')?.getAttribute('aria-current')).toBe('true');
  });

  it('j / k 可从首条遍历到末条，边界不越界', async () => {
    listEntries.mockResolvedValue({ items: entries(3), next_cursor: null, total: 3 });
    renderManager();
    await screen.findByText('条目 1');

    fireEvent.keyDown(listRegion(), { key: 'j' });
    await waitFor(() => expect(fetchEntry).toHaveBeenCalledWith('e1'));
    expect(statusText()).toContain('第 1 / 3 条');

    fireEvent.keyDown(listRegion(), { key: 'j' });
    await waitFor(() => expect(fetchEntry).toHaveBeenCalledWith('e2'));
    expect(statusText()).toContain('第 2 / 3 条');

    fireEvent.keyDown(listRegion(), { key: 'k' });
    await waitFor(() => expect(statusText()).toContain('第 1 / 3 条'));

    // 首条再按 k 不越界
    fireEvent.keyDown(listRegion(), { key: 'k' });
    expect(statusText()).toContain('第 1 / 3 条');

    // 末条再按 j 不越界
    fireEvent.keyDown(listRegion(), { key: 'j' });
    fireEvent.keyDown(listRegion(), { key: 'j' });
    await waitFor(() => expect(statusText()).toContain('第 3 / 3 条'));
    fireEvent.keyDown(listRegion(), { key: 'j' });
    expect(statusText()).toContain('第 3 / 3 条');
  });

  it('F-05 读屏语义：列表容器可聚焦，选中写入 aria-live 文案并随键位更新', async () => {
    listEntries.mockResolvedValue({ items: entries(3), next_cursor: null, total: 3 });
    const { container } = renderManager();
    await screen.findByText('条目 1');

    const region = listRegion();
    expect(region).toHaveAttribute('tabindex', '0');

    fireEvent.keyDown(region, { key: 'j' });
    await waitFor(() => expect(statusText()).toBe('第 1 / 3 条：条目 1'));
    const live = screen
      .queryAllByRole('status')
      .find((node) => node.textContent?.startsWith('第 '));
    expect(live).toHaveAttribute('aria-live', 'polite');
    expect(container.querySelector('[data-entry-id="e1"]')).toHaveAttribute('aria-current', 'true');
    expect(container.querySelectorAll('[data-entry-id][aria-current="true"]')).toHaveLength(1);
    expect(screen.getAllByRole('checkbox', { name: /选中 条目/ })).toHaveLength(3);

    fireEvent.keyDown(region, { key: 'Escape' });
    await waitFor(() => expect(statusText()).toBe(''));
    expect(container.querySelectorAll('[data-entry-id][aria-current="true"]')).toHaveLength(0);
  });

  it('输入类元素内按 j 不触发导航；Esc 清除选中', async () => {
    listEntries.mockResolvedValue({ items: entries(3), next_cursor: null, total: 3 });
    renderManager();
    await screen.findByText('条目 1');

    fireEvent.keyDown(listRegion(), { key: 'j' });
    await waitFor(() => expect(statusText()).toContain('第 1 / 3 条'));

    const checkbox = screen.getByRole('checkbox', { name: '选中 条目 1' });
    fireEvent.keyDown(checkbox, { key: 'j' });
    expect(statusText()).toContain('第 1 / 3 条');

    fireEvent.keyDown(listRegion(), { key: 'Escape' });
    await waitFor(() => expect(statusText()).toBe(''));
    expect(document.querySelector('.kb-mgr__card[aria-current="true"]')).toBeNull();
  });

  it('关闭虚拟化（localStorage=off）时整批渲染，DOM 与改造前一致', async () => {
    localStorage.setItem(KNOWLEDGE_LIST_VIRTUALIZATION_KEY, 'off');
    listEntries.mockResolvedValue({ items: entries(30), next_cursor: null, total: 30 });
    const { container } = renderManager();
    await screen.findByText('条目 30');

    expect(cards(container)).toHaveLength(30);
    expect(container.querySelector('.kb-mgr__cards--virtual')).toBeNull();
  });

  it('窗口高度兜底常量保证首屏有内容（jsdom 无布局）', () => {
    expect(KNOWLEDGE_LIST_FALLBACK_VIEWPORT).toBeGreaterThan(0);
  });
});
