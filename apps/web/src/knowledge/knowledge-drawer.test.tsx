// ============================================================================
// M3c-3 知识库 · 抽屉（方案 D）测试
// 依据：docs/01-产品与设计/知识库工作台抽屉设计-方案D.md §8 验收要点
// 覆盖：默认「本作品」库 / 搜索防抖 / Chip 筛选 / 紧凑卡片 / 抽屉内简易详情 /
//       一键引用 Toast / 空态 / 错误重试 / 全屏管理跳转带筛选。
// ============================================================================

import { createRef } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { KnowledgeDrawer, type KnowledgeDrawerHandle } from './knowledge-drawer';
import { knowledgeClient } from './knowledge-client';
import { clearKnowledgeTagCache } from './knowledge-query';
import type { KnowledgeEntryDetail, KnowledgeEntrySummary } from '@storyforge/contracts';
import { generationSelectionStore } from '../workbench/generation-selection';

const listEntries = vi.fn() as Mock;
const listTags = vi.fn() as Mock;
const fetchEntry = vi.fn() as Mock;
const createRefs = vi.fn() as Mock;
const searchTags = vi.fn() as Mock;

vi.mock('./knowledge-client', () => ({
  knowledgeClient: {
    listEntries: (...args: unknown[]) => listEntries(...args),
    listTags: (...args: unknown[]) => listTags(...args),
    fetchEntry: (...args: unknown[]) => fetchEntry(...args),
    createRefs: (...args: unknown[]) => createRefs(...args),
    searchTags: (...args: unknown[]) => searchTags(...args)
  }
}));

const SUMMARY = {
  kind: 'entry',
  id: 'e1',
  entry_type: 'article',
  title: '世界观速记',
  excerpt: '一段摘要',
  tags: ['世界观'],
  structure_status: 'ready',
  favorite: true,
  pinned: false,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z'
} as unknown as KnowledgeEntrySummary;

const SECOND = { ...SUMMARY, id: 'e2', title: '人物小传' };

const MANY_TAGS: KnowledgeEntrySummary = {
  ...SUMMARY,
  id: 'e3',
  title: '多标签条目',
  tags: ['世界观', '人物', '地点'],
  outline_status: 'ready'
};

const DETAIL = {
  ...SUMMARY,
  original_text: '第一章正文',
  structured: null,
  outline: null,
  version: 1,
  content_hash: 'hash-1'
} as unknown as KnowledgeEntryDetail;

beforeEach(() => {
  vi.clearAllMocks();
  clearKnowledgeTagCache();
  // jsdom 未实现 dialog showModal/close，测试桩保持一致
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event('close')); };
  listEntries.mockResolvedValue({ items: [SUMMARY, SECOND], next_cursor: null, total: 2 });
  listTags.mockResolvedValue([
    { id: 't1', name: '世界观', entry_count: 3 },
    { id: 't2', name: '人物', entry_count: 1 }
  ]);
  searchTags.mockResolvedValue({
    items: [
      {
        id: 't1',
        name: '世界观',
        slug: '世界观',
        scope: 'author',
        work_id: null,
        category: 'custom',
        description: null,
        is_system: false,
        is_pinned: false,
        status: 'active',
        merged_into_id: null,
        usage_count: 3
      }
    ],
    total: 1,
    page: 1,
    page_size: 20
  });
  fetchEntry.mockResolvedValue(DETAIL);
  createRefs.mockResolvedValue([]);
  window.localStorage.clear();
  // M3c-5 T10：store 为跨测试共享单例，用例间清空避免相互污染
  generationSelectionStore.dispatch({ type: 'CLEAR' });
});

function openDrawer(props: { workId: string | null; initialEntries?: string } = { workId: 'w1' }) {
  const ref = createRef<KnowledgeDrawerHandle>();
  render(
    <MemoryRouter {...(props.initialEntries ? { initialEntries: [props.initialEntries] } : {})}>
      <KnowledgeDrawer ref={ref} workId={props.workId} />
    </MemoryRouter>
  );
  ref.current!.open();
  return ref;
}

/** 类型 Chip 行（role=group aria-label=筛选条件）——卡片 meta 也渲染类型名，必须用作用域限定 */
function chipLabel(name: string) {
  return within(screen.getByRole('group', { name: '筛选条件' })).getByRole('button', { name });
}

/** 卡片标题按钮内是首个同名文本节点，取它避免点到详情区重复文本 */
function cardHit(name: string): HTMLElement {
  const first = screen.getAllByText(name)[0];
  if (!first) throw new Error(`未找到「${name}」`);
  const hit = first.closest<HTMLElement>('button.kb-drawer__card-title-hit');
  if (!hit) throw new Error(`「${name}」不在卡片标题按钮内`);
  return hit;
}

describe('KnowledgeDrawer（方案 D）', () => {
  it('有作品上下文时默认落在「本作品」库', () => {
    openDrawer({ workId: 'w1' });
    expect(screen.getByRole('tab', { name: '本作品' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: '全局库' })).toHaveAttribute('aria-selected', 'false');
  });

  it('无作品上下文时只保留「全局库」页签', () => {
    openDrawer({ workId: null });
    expect(screen.queryByRole('tab', { name: '本作品' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '全局库' })).toHaveAttribute('aria-selected', 'true');
  });

  it('渲染紧凑卡片并显示条数', async () => {
    openDrawer();
    await waitFor(() => expect(screen.getAllByText('世界观速记').length).toBeGreaterThan(0));
    expect(screen.getByText('人物小传')).toBeInTheDocument();
    expect(screen.getByText('共 2 条')).toBeInTheDocument();
  });

  it('点击卡片在抽屉内展开简易详情（不跳全页）', async () => {
    openDrawer();
    await waitFor(() => expect(screen.getAllByText('世界观速记').length).toBeGreaterThan(0));
    await userEvent.click(cardHit('世界观速记'));
    await waitFor(() => expect(screen.getByText('第一章正文')).toBeInTheDocument());
    expect(screen.getByText('引用到当前作品')).toBeInTheDocument();
    expect(screen.getByText('查看完整')).toBeInTheDocument();
  });

  it('一键引用成功后弹 Toast 并调用 createRefs', async () => {
    openDrawer();
    await waitFor(() => expect(screen.getAllByText('世界观速记').length).toBeGreaterThan(0));
    const refButton = screen.getAllByRole('button', { name: '引用' })[0];
    if (!refButton) throw new Error('未找到「引用」按钮');
    await userEvent.click(refButton);
    await waitFor(() => expect(screen.getByText('已引用')).toBeInTheDocument());
    expect(createRefs).toHaveBeenCalledWith('w1', { entry_ids: ['e1'] });
  });

  it('切换类型 Chip 会带 types 参数重新检索', async () => {
    openDrawer();
    await userEvent.click(screen.getByRole('button', { name: '论文' }));
    await waitFor(() => {
      expect(listEntries).toHaveBeenCalledWith(
        expect.objectContaining({ scope: 'work', work_id: 'w1', types: ['paper'] })
      );
    });
  });

  it('搜索输入防抖后才应用关键词', async () => {
    openDrawer();
    await waitFor(() => expect(screen.getAllByText('世界观速记').length).toBeGreaterThan(0));
    const before = listEntries.mock.calls.length;
    const search = screen.getByRole('searchbox', { name: '搜索知识条目' });
    fireEvent.change(search, { target: { value: '世界' } });
    expect(listEntries.mock.calls.length).toBe(before);
    await waitFor(() => {
      expect(listEntries).toHaveBeenCalledWith(expect.objectContaining({ keyword: '世界' }));
    });
  });

  // T1.1：抽屉与全页共用检索语法解析（tag: / type: 前缀）
  it('抽屉检索支持 type: 前缀：拆出 types 并回显类型 Chip 选中态', async () => {
    openDrawer();
    await waitFor(() => expect(screen.getAllByText('世界观速记').length).toBeGreaterThan(0));
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索知识条目' }), {
      target: { value: 'type:novel 设定' }
    });
    await waitFor(() => {
      const last = listEntries.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(last.keyword).toBe('设定');
      expect(last.types).toEqual(['novel']);
    });
    expect(chipLabel('小说')).toHaveAttribute('aria-pressed', 'true');
  });

  it('抽屉检索支持 tag: 前缀：经标签检索换成 tag_ids', async () => {
    openDrawer();
    await waitFor(() => expect(screen.getAllByText('世界观速记').length).toBeGreaterThan(0));
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索知识条目' }), {
      target: { value: 'tag:世界观 雪夜' }
    });
    await waitFor(() => {
      const last = listEntries.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(last.keyword).toBe('雪夜');
      expect(last.tag_ids).toEqual(['t1']);
    });
    expect(searchTags).toHaveBeenCalledWith(expect.objectContaining({ q: '世界观', scope: 'work', work_id: 'w1' }));
  });

  // T1.3：抽屉检索栏同样记录最近搜索（本机 localStorage，与全页共用同一存储键）
  it('抽屉检索记录最近搜索，清空聚焦后展示并可复用', async () => {
    openDrawer();
    await waitFor(() => expect(screen.getAllByText('世界观速记').length).toBeGreaterThan(0));
    const search = screen.getByRole('searchbox', { name: '搜索知识条目' });
    fireEvent.change(search, { target: { value: '雪夜' } });
    await waitFor(() => expect(window.localStorage.getItem('kb.search.recent')).toContain('雪夜'));
    fireEvent.click(screen.getByRole('button', { name: '清空' }));
    fireEvent.focus(search);
    expect(screen.getByText('最近搜索')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '雪夜' })).toBeInTheDocument();
  });

  it('紧凑卡片：标签最多 2 个、收藏/大纲标记、点击即选中', async () => {
    listEntries.mockResolvedValue({ items: [MANY_TAGS], next_cursor: null, total: 1 });
    openDrawer();
    await waitFor(() => expect(screen.getByText('多标签条目')).toBeInTheDocument());
    // §3.3：标签 chips 最多 2 个
    expect(screen.getAllByText('世界观').length).toBeGreaterThan(0);
    expect(screen.queryByText('地点')).not.toBeInTheDocument();
    // §3.3：行首图标 + 收藏 ★ + 有大纲 🗂
    expect(screen.getByTitle('已收藏')).toBeInTheDocument();
    expect(screen.getByTitle('已有大纲')).toBeInTheDocument();
    // §3.3：点击卡片在抽屉内展开详情（选中态保留在卡片上）
    await userEvent.click(cardHit('多标签条目'));
    await waitFor(() => expect(screen.getByText('第一章正文')).toBeInTheDocument());
    const selected = screen.getByText('多标签条目').closest('[data-entry-id="e3"]');
    expect(selected).toHaveAttribute('aria-current', 'true');
  });

  it('列表失败时显示错误与重试按钮', async () => {
    listEntries.mockRejectedValue(new Error('网络异常'));
    openDrawer();
    await waitFor(() => expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument());
  });

  it('「全屏管理 →」跳转携带当前筛选与选中条目', async () => {
    const winOpen = vi.spyOn(window, 'open').mockImplementation(() => null);
    openDrawer();
    await waitFor(() => expect(screen.getAllByText('世界观速记').length).toBeGreaterThan(0));
    await userEvent.click(cardHit('世界观速记'));
    await userEvent.click(screen.getByRole('button', { name: '全屏管理 →' }));
    const url = winOpen.mock.calls[0]?.[0] as string;
    expect(url).toContain('/knowledge');
    expect(url).toContain('entry=e1');
    winOpen.mockRestore();
  });

  // ───────────────────────── R15 · 方案 D 补强 ─────────────────────────

  it('R15 抽屉宽度默认 380px 且可调窄/调宽', async () => {
    openDrawer();
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveStyle({ width: '380px' });
    await userEvent.click(screen.getByRole('button', { name: '调窄抽屉' }));
    expect(dialog).toHaveStyle({ width: '360px' });
    expect(screen.getByRole('button', { name: '调窄抽屉' })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: '调宽抽屉' }));
    await userEvent.click(screen.getByRole('button', { name: '调宽抽屉' }));
    expect(dialog).toHaveStyle({ width: '400px' });
  });

  it('R15 宽度变更持久化到 localStorage', async () => {
    openDrawer();
    await userEvent.click(screen.getByRole('button', { name: '调宽抽屉' }));
    expect(window.localStorage.getItem('kb-drawer-width')).toBe('400');
  });

  it('R15 宽度从 localStorage 还原并在重开抽屉时生效', async () => {
    window.localStorage.setItem('kb-drawer-width', '400');
    openDrawer();
    expect(screen.getByRole('dialog')).toHaveStyle({ width: '400px' });
  });

  it('R15 宽度夹取范围 360~420（超界回退夹取）', async () => {
    window.localStorage.setItem('kb-drawer-width', '500');
    openDrawer();
    expect(screen.getByRole('dialog')).toHaveStyle({ width: '420px' });
  });

  it('R15 URL 携带 q/type 时抽屉直达还原筛选', async () => {
    openDrawer({ workId: 'w1', initialEntries: '/work?q=%E4%BA%BA%E7%89%A9&type=novel' });
    await waitFor(() => {
      const last = listEntries.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(last.keyword).toBe('人物');
      expect(last.types).toEqual(['novel']);
    });
    // 类型 Chip 直达还原后应处于激活态
    expect(chipLabel('小说')).toHaveAttribute('aria-pressed', 'true');
    expect(chipLabel('文章')).toHaveAttribute('aria-pressed', 'false');
  });

  it('R15 筛选变化触发带参数的服务端检索', async () => {
    openDrawer();
    await waitFor(() => expect(screen.getAllByText('世界观速记').length).toBeGreaterThan(0));
    await userEvent.type(screen.getByLabelText('搜索知识条目'), '设定');
    await userEvent.click(chipLabel('文章'));
    await waitFor(() => {
      const last = listEntries.mock.calls.at(-1)?.[0] as Record<string, unknown>;
      expect(last.keyword).toBe('设定');
      expect(last.types).toEqual(['article']);
    });
  });

  // M3c-5 T10（D18）：开关默认关闭时抽屉卡片不渲染「加入生成」，DOM 与改造前一致
  it('T10 knowledge-injection 关闭时不渲染「加入生成」按钮', async () => {
    window.localStorage.setItem('knowledge-injection', '0');
    openDrawer();
    await waitFor(() => expect(screen.getAllByText('世界观速记').length).toBeGreaterThan(0));
    expect(screen.queryByTestId('add-to-generation')).toBeNull();
  });

  // M3c-5 T10：开关开启时渲染「加入生成」，点击把条目写入本轮待带入条目 store
  it('T10 knowledge-injection 开启时点击「加入生成」写入待带入条目', async () => {
    window.localStorage.setItem('knowledge-injection', '1');
    openDrawer();
    await waitFor(() => expect(screen.getAllByText('世界观速记').length).toBeGreaterThan(0));
    // 列表两条卡片各渲染一个「加入生成」，取第一条（世界观速记）
    const addButton = screen.getAllByTestId('add-to-generation')[0];
    if (!addButton) throw new Error('未找到「加入生成」按钮');
    expect(addButton).toHaveAttribute('aria-label', '加入生成 世界观速记');
    await userEvent.click(addButton);
    const { items } = generationSelectionStore.getState();
    expect(items).toEqual([{ entry_id: 'e1', title: '世界观速记', entry_type: 'article' }]);
  });

  // M-Rec-1 T06：抽屉保活 —— 关闭再打开保留列表与滚动位置（组件不卸载，列表/筛选本就保留）
  it('T06 关闭再打开保留列表状态并恢复滚动位置', async () => {
    const ref = createRef<KnowledgeDrawerHandle>();
    render(
      <MemoryRouter>
        <KnowledgeDrawer ref={ref} workId="w1" />
      </MemoryRouter>
    );
    ref.current!.open();
    await waitFor(() => expect(screen.getAllByText('世界观速记').length).toBeGreaterThan(0));

    // 滚动到某位置后关闭
    const dialog = document.querySelector('dialog.kb-drawer') as HTMLDialogElement;
    const list = document.querySelector('.kb-drawer__list') as HTMLElement;
    expect(list).not.toBeNull();
    list.scrollTop = 120;
    ref.current!.close();
    await waitFor(() => expect(dialog.open).toBe(false));

    // 重开：滚动恢复，且列表未重新请求（组件未卸载，走缓存）
    const callsBefore = listEntries.mock.calls.length;
    ref.current!.open();
    await waitFor(() => expect(dialog.open).toBe(true));
    const listAgain = document.querySelector('.kb-drawer__list') as HTMLElement;
    expect(listAgain.scrollTop).toBe(120);
    // 列表保留：条目仍在，未触发新的服务端检索（缓存命中）
    expect(screen.getAllByText('世界观速记').length).toBeGreaterThan(0);
    expect(listEntries.mock.calls.length).toBe(callsBefore);
  });

  // M-Rec-1 T06：查看定位（open(entryId)）会检索该条目并选中
  it('T06 open(entryId) 定位条目：按标题检索并选中', async () => {
    const ref = createRef<KnowledgeDrawerHandle>();
    render(
      <MemoryRouter>
        <KnowledgeDrawer ref={ref} workId="w1" />
      </MemoryRouter>
    );
    ref.current!.open('e2');
    await waitFor(() => expect(screen.getAllByText('人物小传').length).toBeGreaterThan(0));
    // 定位后 fetchEntry 被调用（loadDetail），且条目处于选中态
    expect(fetchEntry).toHaveBeenCalledWith('e2', { workId: 'w1' });
    const selected = screen.getByText('人物小传').closest('[data-entry-id="e2"]');
    expect(selected).toHaveAttribute('aria-current', 'true');
  });
});
