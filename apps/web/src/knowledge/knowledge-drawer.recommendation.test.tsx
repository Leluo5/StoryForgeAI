// ============================================================================
// D-5=A（T3.2）知识库抽屉内嵌推荐条测试
// 依据：docs/03-规划与路线/知识库与智能推荐-规格闭环规划方案.md §四 T3.2
//
// 覆盖：
//   - 抽屉未打开 / 开关关闭：不挂载推荐条、零推荐请求
//   - 抽屉打开：复用 RecommendationPanel，请求体 surface='drawer' 且带章节与场景角色
//   - 标题栏关闭抽屉：推荐条卸载，后续上下文变化不再请求
//   - 卡片动作（引用 / 加入生成 / 查看）走既有命令，不新增通路
// ============================================================================

import { createRef } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import type { RecommendItem } from '@storyforge/contracts';
import { KnowledgeDrawer, type KnowledgeDrawerHandle } from './knowledge-drawer';
import { knowledgeClient } from './knowledge-client';
import { generationExtrasStore } from '../workbench/recommendation/generation-extras-store';
import { generationSelectionStore } from '../workbench/generation-selection';

const fetchRecommend = vi.fn() as Mock;
const reportEvents = vi.fn() as Mock;
const listEntries = vi.fn() as Mock;
const listTags = vi.fn() as Mock;
const fetchEntry = vi.fn() as Mock;
const createRefs = vi.fn() as Mock;

vi.mock('../workbench/recommendation/recommendation-client', () => ({
  fetchRecommend: (...args: unknown[]) => fetchRecommend(...args),
  reportEvents: (...args: unknown[]) => reportEvents(...args)
}));

vi.mock('./knowledge-client', () => ({
  knowledgeClient: {
    listEntries: (...args: unknown[]) => listEntries(...args),
    listTags: (...args: unknown[]) => listTags(...args),
    fetchEntry: (...args: unknown[]) => fetchEntry(...args),
    createRefs: (...args: unknown[]) => createRefs(...args)
  }
}));

vi.mock('../settings/feature-settings-context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../settings/feature-settings-context')>();
  return {
    ...actual,
    useFeatureSettingNumber: (_key: string, fallback: number) => fallback
  };
});

const WORK_ID = '11111111-1111-4111-8111-111111111111';
const CHAPTER_ID = '44444444-4444-4444-8444-444444444444';
const ENTRY_ID = '22222222-2222-4222-8222-222222222222';
const CHARACTER_ID = '33333333-3333-4333-8333-333333333333';

const ITEM = {
  id: ENTRY_ID,
  kind: 'entry',
  type: 'setting',
  title: '魔法体系',
  preview: '魔力分十级',
  score: 0.8,
  reason: '与本章场景角色相关',
  reason_detail: { primary: '与本章场景角色相关', signals: [] },
  actions: ['cite', 'add_to_generation', 'open'],
  in_generation: false,
  downranked: false
} as unknown as RecommendItem;

const DETAIL = {
  kind: 'entry',
  id: ENTRY_ID,
  entry_type: 'setting',
  title: '魔法体系',
  original_text: '魔力分十级',
  tags: [],
  structure_status: 'ready',
  favorite: false,
  pinned: false,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  structured: null,
  outline: null,
  version: 1,
  content_hash: 'hash-1'
};

const CONTEXT = { sceneCharacterIds: [CHARACTER_ID] };

beforeEach(() => {
  vi.clearAllMocks();
  // jsdom 未实现 dialog showModal/close，测试桩保持一致
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event('close')); };
  listEntries.mockResolvedValue({ items: [], next_cursor: null, total: 0 });
  listTags.mockResolvedValue([]);
  fetchEntry.mockResolvedValue(DETAIL);
  createRefs.mockResolvedValue([]);
  fetchRecommend.mockResolvedValue({
    req_id: 'server-req',
    items: [ITEM],
    pool_size: 1,
    degraded: false,
    reasons: [],
    empty_reason: null
  });
  reportEvents.mockResolvedValue({ recorded: 1, rejected: 0, degraded: false });
  generationExtrasStore.dispatch({ type: 'CLEAR' });
  generationSelectionStore.dispatch({ type: 'CLEAR' });
});

function renderDrawer(options: { enabled?: boolean; contextVersion?: number } = {}) {
  const ref = createRef<KnowledgeDrawerHandle>();
  const element = (contextVersion: number) => (
    <MemoryRouter>
      <KnowledgeDrawer
        ref={ref}
        workId={WORK_ID}
        recommendation={{
          enabled: options.enabled ?? true,
          chapterId: CHAPTER_ID,
          context: CONTEXT,
          contextVersion
        }}
      />
    </MemoryRouter>
  );
  const view = render(element(options.contextVersion ?? 1));
  return { ref, view, rerenderWith: (contextVersion: number) => view.rerender(element(contextVersion)) };
}

/** 抽屉请求体：仅取推荐端点那一条调用 */
function recommendBody(): Record<string, unknown> {
  expect(fetchRecommend).toHaveBeenCalled();
  return fetchRecommend.mock.calls[0]?.[1] as Record<string, unknown>;
}

describe('知识库抽屉推荐条（D-5=A / T3.2）', () => {
  it('抽屉未打开时不发推荐请求，也不渲染推荐条', async () => {
    renderDrawer();
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('kb-drawer-recommend')).toBeNull();
    expect(fetchRecommend).not.toHaveBeenCalled();
  });

  it('抽屉打开后按 surface=drawer 请求，并带当前章节与场景角色', async () => {
    const { ref } = renderDrawer();
    await act(async () => { ref.current?.open(); });
    await waitFor(() => expect(fetchRecommend).toHaveBeenCalledTimes(1));
    expect(fetchRecommend.mock.calls[0]?.[0]).toBe(WORK_ID);
    const body = recommendBody();
    expect(body.surface).toBe('drawer');
    expect(body.chapter_id).toBe(CHAPTER_ID);
    expect(body.scene_character_ids).toEqual([CHARACTER_ID]);
    expect(await screen.findByTestId('kb-drawer-recommend')).toBeInTheDocument();
  });

  it('推荐开关关闭时抽屉打开也不请求、不渲染推荐条', async () => {
    const { ref } = renderDrawer({ enabled: false });
    await act(async () => { ref.current?.open(); });
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('kb-drawer-recommend')).toBeNull();
    expect(fetchRecommend).not.toHaveBeenCalled();
  });

  it('标题栏关闭抽屉后推荐条卸载，上下文变化不再请求', async () => {
    const { ref, rerenderWith } = renderDrawer();
    await act(async () => { ref.current?.open(); });
    await waitFor(() => expect(fetchRecommend).toHaveBeenCalledTimes(1));

    await userEvent.click(screen.getByRole('button', { name: '关闭知识库' }));
    await waitFor(() => expect(screen.queryByTestId('kb-drawer-recommend')).toBeNull());

    // 关闭态：模拟工作台上下文版本号变化，不应产生新请求
    rerenderWith(2);
    await act(async () => { await Promise.resolve(); });
    expect(fetchRecommend).toHaveBeenCalledTimes(1);
  });

  it('引用 / 加入生成 / 查看走既有命令', async () => {
    const { ref } = renderDrawer();
    await act(async () => { ref.current?.open(); });
    await waitFor(() => expect(fetchRecommend).toHaveBeenCalledTimes(1));

    // 引用：复用 knowledgeClient.createRefs（与抽屉卡片「引用」同一通路）
    await userEvent.click(await screen.findByRole('button', { name: '引用' }));
    await waitFor(() => expect(createRefs).toHaveBeenCalledWith(WORK_ID, { entry_ids: [ENTRY_ID] }));

    // 加入生成：复用 generationExtrasStore（会话态单例）
    await userEvent.click(screen.getByRole('button', { name: '加入生成' }));
    expect(generationExtrasStore.getState().extras.extra_entry_ids).toEqual([ENTRY_ID]);
    expect(generationSelectionStore.getState().items.map((item) => item.entry_id)).toEqual([ENTRY_ID]);

    // 查看：抽屉内选中该条目并加载详情（既有 fetchEntry 通路，不跳全页）
    await userEvent.click(screen.getByRole('button', { name: '查看' }));
    await waitFor(() => expect(fetchEntry).toHaveBeenCalledWith(ENTRY_ID, { workId: WORK_ID }));
    expect(await screen.findByRole('button', { name: '收起详情' })).toBeInTheDocument();

    // 全程只有推荐端点一次请求：动作未新增通路
    expect(fetchRecommend).toHaveBeenCalledTimes(1);
  });
});
