// ============================================================================
// M-Rec-1 T07 · 推荐面板组件测试
// 依据：docs/04-功能交付档案/M-Rec-1-智能推荐/03-任务规划.md §五 T07
//
// 覆盖：
//   - enabled=false 整块不渲染（D13 fail-open）
//   - collapsed 条带 → 点击展开 → opening/loading 骨架 → ready 渲染卡片
//   - ready 后曝光上报 impress；降级弱提示
//   - empty_cold（冷启动 + 去录入）/ empty_hint（继续写作）
//   - error（插画 + 重试，不阻塞编辑器）→ 重试后恢复 ready
//   - stale（失败但有缓存：显示缓存 + 弱提示）
//   - reqId 竞态：慢请求晚返回被丢弃，快请求结果生效
//   - 换一批：exclude = 当前展示；连续 3 次清空 exclude 防挖空
//   - 防抖：文本 800ms、角色 300ms
//   - 引用（createRefs 通路 + cite 上报）、加入生成（extras store）
// ============================================================================

import { createElement, type ReactNode } from 'react';
import { fireEvent, render, screen, within, act, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { RecommendItem, RecommendResponse } from '@storyforge/contracts';
import { CHARACTER_DEBOUNCE_MS, TEXT_DEBOUNCE_MS } from './recommendation-reducer';
import { RecommendationPanel, type RecommendationContextSource } from './recommendation-panel';

const fetchRecommend = vi.fn() as Mock;
const reportEvents = vi.fn() as Mock;
const createRefs = vi.fn() as Mock;
const extrasDispatch = vi.fn() as Mock;

vi.mock('./recommendation-client', () => ({
  fetchRecommend: (...args: unknown[]) => fetchRecommend(...args),
  reportEvents: (...args: unknown[]) => reportEvents(...args)
}));

vi.mock('../../knowledge/knowledge-client', () => ({
  knowledgeClient: { createRefs: (...args: unknown[]) => createRefs(...args) }
}));

vi.mock('./generation-extras-store', () => ({
  generationExtrasStore: { dispatch: (action: unknown) => extrasDispatch(action) }
}));

vi.mock('@storyforge/ui', () => ({
  Button: ({ children, loading, ...rest }: { children?: ReactNode; loading?: boolean } & Record<string, unknown>) =>
    createElement('button', { type: 'button', 'aria-busy': loading ? 'true' : undefined, ...rest }, children)
}));

const WORK_ID = '11111111-1111-4111-8111-111111111111';
const CHAPTER_ID = '44444444-4444-4444-8444-444444444444';
const ENTRY_ID = '22222222-2222-4222-8222-222222222222';
let reqSeq = 0;

function mockItem(overrides: Partial<RecommendItem> = {}): RecommendItem {
  return {
    id: ENTRY_ID,
    kind: 'entry',
    type: '设定',
    title: '魔法体系',
    preview: '魔力分十级',
    score: 0.8,
    reason: '与本章标签高度匹配',
    reason_detail: { primary: '标签命中本作品', signals: [] },
    actions: ['cite', 'add_to_generation', 'open'],
    in_generation: false,
downranked: false,
    ...overrides
  };
}

function mockResponse(items: RecommendItem[], overrides: Partial<RecommendResponse> = {}): RecommendResponse {
  return {
    req_id: 'server-req',
    items,
    pool_size: items.length,
    degraded: false,
    reasons: [],
    empty_reason: items.length > 0 ? null : 'no_hint',
    ...overrides
  };
}

function renderPanel(overrides: Record<string, unknown> = {}) {
  const context: RecommendationContextSource = { textWindow: '初始文本', workTags: ['奇幻'] };
  const onOpen = vi.fn();
  const onEnterContent = vi.fn();
  const props = {
    workId: WORK_ID,
    chapterId: CHAPTER_ID,
    surface: 'editor' as const,
    enabled: true,
    context,
    contextVersion: 1,
    onOpen,
    onEnterContent,
    ...overrides
  };
  const view = render(<RecommendationPanel {...props} />);
  return { ...view, props, onOpen, onEnterContent };
}

/** 结算微任务（fake timers 下 waitFor 会死锁，用 act 同步 flush promise 链） */
async function tick(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** 折叠态点击条带展开面板（同步派发 + 结算 promise 链） */
async function openPanel(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: /智能推荐/ }));
  await tick();
  expect(fetchRecommend).toHaveBeenCalled();
}

describe('RecommendationPanel', () => {
  beforeEach(() => {
    reqSeq = 0;
    vi.useFakeTimers();
    vi.stubGlobal('crypto', { randomUUID: () => `req-${++reqSeq}` });
    fetchRecommend.mockResolvedValue(mockResponse([mockItem()]));
    reportEvents.mockResolvedValue({ recorded: 0, rejected: 0, degraded: false });
    createRefs.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('enabled=false 时整块不渲染', () => {
    const { container } = renderPanel({ enabled: false });
    expect(container.firstChild).toBeNull();
    expect(fetchRecommend).not.toHaveBeenCalled();
  });

  it('surface 契约校验：按传入 surface 透传，不写死 editor', async () => {
    renderPanel({ surface: 'role_map' });
    await openPanel();
    expect(fetchRecommend).toHaveBeenCalledWith(WORK_ID, expect.objectContaining({ surface: 'role_map' }));
  });

  it('autoOpen（抽屉推荐条）挂载即按 surface=drawer 请求；默认右栏仍从折叠条带开始', async () => {
    // 默认挂载（右栏）：保持折叠，不请求
    const collapsed = renderPanel({ surface: 'drawer' });
    await tick();
    expect(fetchRecommend).not.toHaveBeenCalled();
    collapsed.unmount();

    // autoOpen（抽屉）：collapsed → opening → loading，复用同一请求通路
    renderPanel({ surface: 'drawer', autoOpen: true });
    for (let round = 0; round < 3; round += 1) await tick();
    expect(fetchRecommend).toHaveBeenCalledWith(WORK_ID, expect.objectContaining({ surface: 'drawer' }));
    expect(screen.getByText('魔法体系')).toBeInTheDocument();
  });

  it('折叠态显示条带；点击展开经骨架进入 ready 并渲染卡片', async () => {
    renderPanel();
    expect(screen.getByText('智能推荐')).toBeInTheDocument();
    expect(screen.queryByText('魔法体系')).toBeNull();

    await openPanel();
    expect(screen.getByText('魔法体系')).toBeInTheDocument();
    expect(screen.getByText('魔力分十级')).toBeInTheDocument();
    // 默认展示 5 条（本例 1 条），不出现「展开全部」
    expect(screen.queryByText(/展开全部/)).toBeNull();
  });

  it('ready 后批量上报 impress 曝光事件；降级时显示弱提示', async () => {
    fetchRecommend.mockResolvedValue(
      mockResponse(
        [mockItem(), mockItem({ id: '33333333-3333-4333-8333-333333333333', title: '第二候选' })],
        { degraded: true, reasons: ['one_hop_failed'] }
      )
    );
    renderPanel();
    await openPanel();
    expect(screen.getByText('第二候选')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('部分推荐来源暂不可用');
    expect(reportEvents).toHaveBeenCalledWith(
      WORK_ID,
      expect.arrayContaining([
        expect.objectContaining({ type: 'impress', entry_id: ENTRY_ID, position: 0 }),
        expect.objectContaining({ type: 'impress', entry_id: '33333333-3333-4333-8333-333333333333', position: 1 })
      ])
    );
  });

  it('冷启动返回 empty_cold：显示去录入并触发回调', async () => {
    fetchRecommend.mockResolvedValue(mockResponse([], { empty_reason: 'cold_start' }));
    const { onEnterContent } = renderPanel();
    await openPanel();
    expect(screen.getByText('还没有可推荐的内容')).toBeInTheDocument();
    expect(screen.getByText('先录入一些设定或角色，推荐会更准。')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '去录入' }));
    expect(onEnterContent).toHaveBeenCalledTimes(1);
  });

  it('有上下文但无命中返回 empty_hint：提示继续写作', async () => {
    fetchRecommend.mockResolvedValue(mockResponse([], { empty_reason: 'no_hint' }));
    renderPanel();
    await openPanel();
    expect(screen.getByText('暂时没有合适的推荐')).toBeInTheDocument();
    expect(screen.getByText('继续写作以获得推荐')).toBeInTheDocument();
  });

  it('请求失败无缓存进入 error 态：不阻塞编辑器，可重试恢复', async () => {
    fetchRecommend.mockRejectedValueOnce(new Error('推荐服务不可用'));
    renderPanel();
    await openPanel();
    expect(screen.getByRole('alert')).toHaveTextContent('推荐加载失败');
    expect(screen.getByText('编辑器不受影响，可稍后重试。')).toBeInTheDocument();
    expect(screen.getByText('推荐服务不可用')).toBeInTheDocument();

    fetchRecommend.mockResolvedValueOnce(mockResponse([mockItem()]));
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await tick();
    expect(screen.getByText('魔法体系')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('失败但有缓存进入 stale：显示缓存弱提示（不渲染候选列表）', async () => {
    renderPanel();
    await openPanel();
    expect(screen.getByText('魔法体系')).toBeInTheDocument();

    fetchRecommend.mockRejectedValueOnce(new Error('网络异常'));
    fireEvent.click(screen.getByRole('button', { name: '换一批' }));
    await tick();
    expect(screen.getByRole('status')).toHaveTextContent('网络不稳，显示缓存');
    // stale 态只展示弱提示 + 折叠条带，不渲染候选卡片列表（设计使然）
    expect(screen.queryByText('魔法体系')).toBeNull();
  });

  it('reqId 竞态：慢请求晚返回被丢弃，快请求结果生效', async () => {
    let resolveSlow: (value: RecommendResponse) => void = () => {};
    // 首次（展开触发）请求挂起；角色上下文变化后的第二次请求立即返回
    fetchRecommend
      .mockImplementationOnce((): Promise<RecommendResponse> => new Promise((resolve) => { resolveSlow = resolve; }))
      .mockResolvedValueOnce(mockResponse([mockItem({ id: '55555555-5555-4555-8555-555555555555', title: '快请求候选' })]));

    const { rerender } = renderPanel();
    await openPanel();

    // 角色变化（contextVersion 1→2）触发短防抖请求
    rerender(
      <RecommendationPanel
        workId={WORK_ID}
        chapterId={CHAPTER_ID}
        surface="editor"
        enabled
        context={{ textWindow: '初始文本', sceneCharacterIds: ['char-1'] }}
        contextVersion={2}
        onOpen={() => {}}
      />
    );
    await act(async () => {
      vi.advanceTimersByTime(CHARACTER_DEBOUNCE_MS);
    });
    await tick();
    expect(screen.getByText('快请求候选')).toBeInTheDocument();

    // 慢请求此时才返回：reqId 已过期，应被整条丢弃
    await act(async () => {
      resolveSlow(mockResponse([mockItem({ title: '慢请求候选' })]));
    });
    await tick();
    expect(screen.queryByText('慢请求候选')).toBeNull();
    expect(screen.getByText('快请求候选')).toBeInTheDocument();
  });

  it('换一批：exclude 含当前展示；连续 3 次清空 exclude 防挖空', async () => {
    renderPanel();
    await openPanel();
    expect(screen.getByRole('button', { name: '换一批' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '换一批' }));
    await tick();
    const second = fetchRecommend.mock.calls[1]![1] as { exclude_ids: string[] };
    expect(second.exclude_ids).toContain(ENTRY_ID);

    fireEvent.click(screen.getByRole('button', { name: '换一批' }));
    await tick();
    const third = fetchRecommend.mock.calls[2]![1] as { exclude_ids: string[] };
    expect(third.exclude_ids).toEqual([ENTRY_ID, ENTRY_ID]);

    fireEvent.click(screen.getByRole('button', { name: '换一批' }));
    await tick();
    const fourth = fetchRecommend.mock.calls[3]![1] as { exclude_ids: string[] };
    expect(fourth.exclude_ids).toEqual([]);
  });

  it('文本上下文变化防抖 800ms 后刷新', async () => {
    const { rerender } = renderPanel();
    await openPanel();
    expect(screen.getByRole('button', { name: '换一批' })).toBeInTheDocument();
    const beforeText = fetchRecommend.mock.calls.length;

    rerender(
      <RecommendationPanel
        workId={WORK_ID}
        chapterId={CHAPTER_ID}
        surface="editor"
        enabled
        context={{ textWindow: '新的文本窗口', workTags: ['奇幻'] }}
        contextVersion={2}
        onOpen={() => {}}
      />
    );
    await act(async () => {
      vi.advanceTimersByTime(TEXT_DEBOUNCE_MS - 1);
    });
    await tick();
    expect(fetchRecommend.mock.calls.length).toBe(beforeText);
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    await tick();
    expect(fetchRecommend.mock.calls.length).toBe(beforeText + 1);
  });

  it('角色上下文变化防抖 300ms 后刷新', async () => {
    const { rerender } = renderPanel();
    await openPanel();
    expect(screen.getByRole('button', { name: '换一批' })).toBeInTheDocument();
    const before = fetchRecommend.mock.calls.length;

    rerender(
      <RecommendationPanel
        workId={WORK_ID}
        chapterId={CHAPTER_ID}
        surface="editor"
        enabled
        context={{ textWindow: '初始文本', sceneCharacterIds: ['char-1'] }}
        contextVersion={2}
        onOpen={() => {}}
      />
    );
    await act(async () => {
      vi.advanceTimersByTime(CHARACTER_DEBOUNCE_MS);
    });
    await tick();
    expect(fetchRecommend.mock.calls.length).toBe(before + 1);
  });

  it('D-4=B：请求体携带当前场景角色，text_window 保持为空；切换场景后随新角色刷新', async () => {
    const first = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
    const { rerender } = renderPanel({ context: { textWindow: '', sceneCharacterIds: first } });
    await openPanel();
    const initial = fetchRecommend.mock.calls[0]![1] as { scene_character_ids: string[]; text_window: string };
    expect(initial.scene_character_ids).toEqual(first);
    expect(initial.text_window).toBe('');

    // 切换场景：角色集合变化（contextVersion 递增）后按新集合重新请求
    const next = ['33333333-3333-4333-8333-333333333333'];
    rerender(
      <RecommendationPanel
        workId={WORK_ID}
        chapterId={CHAPTER_ID}
        surface="editor"
        enabled
        context={{ textWindow: '', sceneCharacterIds: next }}
        contextVersion={2}
        onOpen={() => {}}
      />
    );
    await act(async () => {
      vi.advanceTimersByTime(CHARACTER_DEBOUNCE_MS);
    });
    await tick();
    const latest = fetchRecommend.mock.calls.at(-1)![1] as { scene_character_ids: string[]; text_window: string };
    expect(latest.scene_character_ids).toEqual(next);
    expect(latest.text_window).toBe('');
  });

  it('引用：走 createRefs 通路并上报 cite，成功后标「已引用」', async () => {
    renderPanel();
    await openPanel();
    expect(screen.getByRole('button', { name: '引用' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '引用' }));
    await tick();
    expect(createRefs).toHaveBeenCalledWith(WORK_ID, { entry_ids: [ENTRY_ID] });
    expect(screen.getByRole('button', { name: '已引用' })).toBeInTheDocument();
    expect(reportEvents).toHaveBeenCalledWith(
      WORK_ID,
      expect.arrayContaining([expect.objectContaining({ type: 'cite', entry_id: ENTRY_ID })])
    );
  });

  it('加入生成：entry 走 ADD_ENTRY、character 走 ADD_FOCUS，并上报 add_gen', async () => {
    fetchRecommend.mockResolvedValue(
      mockResponse([
        mockItem(),
        mockItem({ id: '66666666-6666-4666-8666-666666666666', kind: 'character', type: '角色', title: '艾拉', actions: ['add_to_generation', 'open'] })
      ])
    );
    renderPanel();
    await openPanel();
    expect(screen.getAllByRole('button', { name: '加入生成' }).length).toBe(2);

    // 定位 entry 卡片（data-entry-id）内「加入生成」
    const entryCard = document.querySelector(`[data-entry-id="${ENTRY_ID}"]`);
    expect(entryCard).not.toBeNull();
    const entryAddButton = within(entryCard as HTMLElement).getByRole('button', { name: '加入生成' });
    fireEvent.click(entryAddButton);
    await tick();
    expect(extrasDispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'ADD_ENTRY', item: expect.objectContaining({ id: ENTRY_ID }) })
    );

    // character 卡片内「加入生成」→ ADD_FOCUS
    const charCard = document.querySelector(`[data-entry-id="66666666-6666-4666-8666-666666666666"]`);
    expect(charCard).not.toBeNull();
    const charAddButton = within(charCard as HTMLElement).getByRole('button', { name: '加入生成' });
    fireEvent.click(charAddButton);
    await tick();
    expect(extrasDispatch).toHaveBeenCalledWith({ type: 'ADD_FOCUS', id: '66666666-6666-4666-8666-666666666666', label: '艾拉' });
    expect(reportEvents).toHaveBeenCalledWith(
      WORK_ID,
      expect.arrayContaining([expect.objectContaining({ type: 'add_gen', entry_id: '66666666-6666-4666-8666-666666666666' })])
    );
    // 已加入后按钮置为「已加入」（entry 主按钮 + character 副按钮）
    expect(screen.getAllByRole('button', { name: '已加入' }).length).toBeGreaterThan(0);
  });

  it('「查看」打开知识抽屉定位条目', async () => {
    const { onOpen } = renderPanel();
    await openPanel();
    expect(screen.getByRole('button', { name: '查看' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '查看' }));
    expect(onOpen).toHaveBeenCalledWith(ENTRY_ID);
  });
});
