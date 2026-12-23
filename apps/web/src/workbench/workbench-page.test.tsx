import 'fake-indexeddb/auto';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { Chapter, PlotNode, PlotTree, TreeResponse } from '@storyforge/contracts';
import { createEmptyDocument } from '@storyforge/editor-schema';
import { WorkbenchRoute, type WorkbenchClient } from './workbench-page';
import { generationSelectionStore } from './generation-selection';
import { generationExtrasStore } from './recommendation/generation-extras-store';
import { ApiError } from '../api/client';

// M3c-13 A-4：右栏生成态条带会拉取本章 AI 任务列表；本文件不验收该条带，
// 统一返回空列表，避免测试环境向不存在的 API 发请求（其余 ai-client 导出保持真实实现）。
vi.mock('../ai/ai-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ai/ai-client')>();
  return {
    ...actual,
    listAiTasks: async () => ({ tasks: [], total: 0, page: 1, page_size: 5 })
  };
});

const workId = crypto.randomUUID();
const chapterId = crypto.randomUUID();
const volumeId = crypto.randomUUID();
const now = new Date().toISOString();
const chapter: Chapter = {
  id: chapterId, work_id: workId, volume_id: volumeId, title: '第一章', position: 0,
  version: 0, content_hash: 'a'.repeat(64), document: createEmptyDocument()
};
const tree: TreeResponse = {
  work: {
    id: workId, author_id: crypto.randomUUID(), title: '深链作品', description: '', status: 'active',
    is_public: true, access_code: '',
    created_at: now, updated_at: now
  },
  volumes: [{ id: volumeId, work_id: workId, title: '第一卷', position: 0 }],
  chapters: [{ id: chapterId, work_id: workId, volume_id: volumeId, title: '第一章', position: 0, version: 0, content_hash: 'a'.repeat(64) }]
};

function plotClientFixture(): NonNullable<WorkbenchClient['plot']> {
  return {
    fetchTree: vi.fn(async () => ({ tree: null, nodes: [], links: [], groups: [] }))
  } as unknown as NonNullable<WorkbenchClient['plot']>;
}

function client(): WorkbenchClient {
  return {
    getTree: vi.fn().mockResolvedValue(tree),
    createVolume: vi.fn(), renameVolume: vi.fn(), reorderVolumes: vi.fn(),
    createChapter: vi.fn(), renameChapter: vi.fn(), reorderChapters: vi.fn(),
    getChapter: vi.fn().mockResolvedValue(chapter), saveChange: vi.fn(),
    plot: plotClientFixture()
  };
}

function LocationProbe() {
  return <output data-testid="location">{useLocation().search}</output>;
}

function renderPage(api: WorkbenchClient, entry = `/works/${workId}/write/${chapterId}?tab=manuscript&panel=recommend`) {
  return render(<MemoryRouter initialEntries={[entry]}><Routes>
    <Route path="/works/:workId/write/:chapterId" element={<><WorkbenchRoute client={api} /><LocationProbe /></>} />
  </Routes></MemoryRouter>);
}

beforeAll(() => {
  Range.prototype.getClientRects = (): DOMRectList => ({
    length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator]
  }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event('close')); };
  // restoreMocks 会清空 beforeAll 中 vi.fn 的实现，这里用纯函数，避免 matchMedia 返回 undefined
  window.matchMedia = (media: string) => ({
    matches: false, media, onchange: null,
    addEventListener: () => undefined, removeEventListener: () => undefined,
    addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false
  }) as unknown as MediaQueryList;
});

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('storyforge-theme', 'light');
});

describe('WorkbenchRoute', () => {
  it('uses Routes and Route params to load the exact work and chapter', async () => {
    const api = client();
    renderPage(api);
    expect(await screen.findByRole('heading', { name: '深链作品' })).toBeVisible();
    await waitFor(() => expect(api.getChapter).toHaveBeenCalledWith(workId, chapterId));
    expect(api.getTree).toHaveBeenCalledWith(workId);
    // LocationProbe 的 output 也是隐式 status，这里按文本定位保存状态
    await waitFor(() => expect(screen.getAllByRole('status').map((node) => node.textContent)).toContain('已同步'));
  });

  it('normalizes invalid deep-link state and persists panel collapse per work', async () => {
    const api = client();
    renderPage(api, `/works/${workId}/write/${chapterId}?tab=revisions&panel=comments`);
    expect(await screen.findByTestId('location')).toHaveTextContent('?tab=manuscript&panel=recommend');
    // 需求1：左侧栏宽度拖动条已移除，展开/收起仍可用 —— 点击「收起左侧栏」收起并持久化 leftCollapsed
    const collapse = await screen.findByRole('button', { name: '收起左侧栏' });
    await userEvent.click(collapse);
    expect(await screen.findByRole('button', { name: '展开左侧栏' })).toBeInTheDocument();
    // 持久化经 rAF 节流 + 150ms 防抖异步写入，需等待防抖完成后再断言 localStorage
    await waitFor(() => expect(JSON.parse(localStorage.getItem(`storyforge-workbench:${workId}`)!)).toMatchObject({ leftCollapsed: true }));
    // 点击展开恢复
    await userEvent.click(screen.getByRole('button', { name: '展开左侧栏' }));
    expect(await screen.findByRole('button', { name: '收起左侧栏' })).toBeInTheDocument();
  });

  it('restores focus to the narrow-screen navigation trigger after closing its dialog', async () => {
    renderPage(client());
    const trigger = await screen.findByRole('button', { name: '打开章节导航' });
    await userEvent.click(trigger);
    expect(screen.getByRole('dialog', { name: '章节导航' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: '关闭章节导航' }));
    expect(trigger).toHaveFocus();
  });

  it('ports the rich-text / markdown switch into the header and puts it right of the mode row', async () => {
    const api = client();
    const view = renderPage(api);
    await waitFor(() => expect(view.container.querySelector('.ProseMirror')).not.toBeNull());
    // 需求3：编辑模式切换按钮 portal 到页头第三行容器（返回作品库下方），正文区不再内联渲染
    const slot = view.container.querySelector('.workbench-editor-mode') as HTMLDivElement;
    expect(slot).not.toBeNull();
    expect(within(slot).getByRole('group', { name: '编辑模式' })).toBeVisible();
    // 模式切换按钮只出现在页头插槽；正文区不再内联渲染该控件（底栏状态栏是另一处 group，不参与此断言）
    expect(view.container.querySelector('section[aria-label="正文编辑器"] > .editor-mode-controls')).toBeNull();
    // 正文文本框填满中央区
    expect(view.container.querySelector('.ProseMirror')).toBeVisible();
  });

  // 需求5：折叠 / 展开左侧栏使用与共享导航工具栏同款结构（aria-expanded + 展开/收起 标签）
  it('uses the shared side-nav collapse toggle style for the left panel', async () => {
    const api = client();
    renderPage(api);
    await screen.findByRole('heading', { name: '深链作品' });
    const toggle = await screen.findByRole('button', { name: '收起左侧栏' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle.querySelector('.panel-collapse-toggle__label')).toHaveTextContent('收起');
    await userEvent.click(toggle);
    expect(await screen.findByRole('button', { name: '展开左侧栏' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps the manuscript editor mounted when switching to the plot tab', async () => {
    const api = client();
    const view = renderPage(api);
    await screen.findByRole('heading', { name: '深链作品' });
    await waitFor(() => expect(view.container.querySelector('.ProseMirror')).not.toBeNull());
    const editor = view.container.querySelector('.ProseMirror')!;

    // 中央页签栏已移除（需求三改由 header「剧情树」按钮切换），改用 header 功能入口进入剧情
    await userEvent.click(within(screen.getByRole('group', { name: '创作功能入口' })).getByRole('button', { name: '剧情树' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('?tab=plot&panel=recommend'));
    // 正文编辑器不能被卸载，只是收进 hidden 容器
    expect(view.container.querySelector('.ProseMirror')).toBe(editor);
    expect(editor.closest('[hidden]')).not.toBeNull();
    expect(await screen.findByRole('button', { name: '新建空树' })).toBeVisible();
  });

  it('opens the plot tab and panel from a deep link', async () => {
    const api = client();
    renderPage(api, `/works/${workId}/write/${chapterId}?tab=plot&panel=plot`);
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('?tab=plot&panel=recommend'));
    expect(await screen.findByRole('button', { name: '新建空树' })).toBeVisible();
    await waitFor(() => expect(api.plot?.fetchTree).toHaveBeenCalledWith(workId));
  });

  // W20 T01：知识成为五个固定身份之一（推荐/角色/生成/待处理/知识），深链合法并渲染只读摘要
  it('renders the knowledge identity panel from a deep link', async () => {
    const api = client();
    renderPage(api, `/works/${workId}/write/${chapterId}?tab=manuscript&panel=knowledge`);
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('panel=knowledge'));
    const rightTabs = screen.getByRole('tablist', { name: '右侧面板' });
    for (const name of ['推荐', '角色', '生成', '待处理', '知识']) {
      expect(within(rightTabs).getByRole('tab', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('tabpanel', { name: '知识' })).toBeVisible();
  });

  // 未在作品库选择作品直接进入工作台（或作品已被删除）时，getTree 返回 404，
  // 应默认重定向回作品库 /works，而不是停留在报错页面。
  // T29：工作台顶部工具栏新增「知识库」按钮，打开左侧浮层抽屉；正文编辑器保持挂载，关闭后焦点归还触发按钮（D01）
  it('opens the knowledge drawer from the header and keeps the editor mounted', async () => {
    const api = client();
    const view = renderPage(api);
    await screen.findByRole('heading', { name: '深链作品' });
    await waitFor(() => expect(view.container.querySelector('.ProseMirror')).not.toBeNull());
    const editor = view.container.querySelector('.ProseMirror')!;

    const trigger = screen.getByRole('button', { name: '知识库' });
    await userEvent.click(trigger);
    expect(screen.getByRole('dialog', { name: '知识库' })).toBeVisible();
    // 抽屉是浮层，不卸载正文编辑器
    expect(view.container.querySelector('.ProseMirror')).toBe(editor);
    // 关闭后焦点归还触发按钮
    await userEvent.click(screen.getByRole('button', { name: '关闭知识库' }));
    expect(trigger).toHaveFocus();
  });

  it('redirects to the works page when the work no longer exists (getTree 404)', async () => {
    const api = client();
    api.getTree = vi.fn().mockRejectedValue(
      new ApiError(404, 'WORK_NOT_FOUND', '作品不存在', null, 'req-404')
    );
    render(<MemoryRouter initialEntries={[`/works/${workId}/write/${chapterId}`]}><Routes>
      <Route path="/works/:workId/write/:chapterId" element={<><WorkbenchRoute client={api} /><LocationProbe /></>} />
      <Route path="/works" element={<output data-testid="works-page">作品库</output>} />
    </Routes></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('works-page')).toBeInTheDocument());
    // 工作台不再渲染，作品库兜底可见
    expect(screen.queryByRole('heading', { name: '深链作品' })).toBeNull();
  });

  // W20 T01：Agent 管理不再占右栏，旧深链重定向到中央「创作工具」+ 生成面板
  it('redirects the legacy agent deep link to the tools tab and generation panel', async () => {
    const api = client();
    renderPage(api, `/works/${workId}/write/${chapterId}?tab=manuscript&panel=agent`);
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('?tab=tools&panel=ai'));
    expect(screen.getByRole('tabpanel', { name: '创作工具' })).toBeVisible();
    expect(screen.getByRole('tabpanel', { name: '生成' })).toBeVisible();
  });

  // 功能入口（写作 / 角色版图 / 剧情树 / 创作工具）位于写作工作台页头，点击后导航到对应功能。
  it('renders the four feature entries and navigates to each target on click', async () => {
    const api = client();
    renderPage(api);
    await screen.findByRole('heading', { name: '深链作品' });

    const entries = screen.getByRole('group', { name: '创作功能入口' });
    // 写作：切回中央写作页签
    expect(within(entries).getByRole('button', { name: '写作' })).toBeVisible();
    expect(within(entries).getByRole('button', { name: '角色版图' })).toBeVisible();
    expect(within(entries).getByRole('button', { name: '剧情树' })).toBeVisible();
    expect(within(entries).getByRole('button', { name: '创作工具' })).toBeVisible();

    // 写作：切换到中央 manuscript 页签
    await userEvent.click(within(entries).getByRole('button', { name: '写作' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('?tab=manuscript&panel=recommend'));

    // 角色版图：切换到中央 roles 页签并同步打开右侧 role 面板
    await userEvent.click(within(entries).getByRole('button', { name: '角色版图' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('?tab=roles&panel=role'));

    // 剧情树：切换到中央 plot 页签并同步打开右侧 plot 面板
    await userEvent.click(within(entries).getByRole('button', { name: '剧情树' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('?tab=plot&panel=recommend'));

    // 创作工具：切换为独立中央视图（tools 页签），不再打开右侧 AI 面板
    await userEvent.click(within(entries).getByRole('button', { name: '创作工具' }));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('?tab=tools&panel=recommend'));
    // 独立中央视图渲染创作工具面板
    expect(screen.getByRole('tabpanel', { name: '创作工具' })).toBeVisible();
  });
});

// M3c-5 T10：生成前确认条（D18：开关关闭时不渲染；开启且有待带入条目时渲染，生成成功后清空选择）
describe('WorkbenchRoute generation bar', () => {
  beforeEach(() => {
    generationExtrasStore.dispatch({ type: 'CLEAR' });
    generationSelectionStore.dispatch({ type: 'CLEAR' });
  });

  it('renders nothing when the knowledge-injection flag is off', async () => {
    renderPage(client());
    await screen.findByRole('heading', { name: '深链作品' });
    generationSelectionStore.dispatch({ type: 'ADD', items: [{ entry_id: crypto.randomUUID(), title: '设定集', entry_type: 'article' }] });
    expect(screen.queryByTestId('generation-bar')).toBeNull();
  });

  it('renders the bar when enabled, shows the selection and clears it after a successful generation', async () => {
    const timestamp = new Date().toISOString();
    const body = (payload: unknown) => new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const taskId = crypto.randomUUID();
    // 按请求路径分流：注入包解析（T09）与创建任务（复用创作工具通路）
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url.includes('/knowledge/injection')) {
        return body({ data: { refs: [], total_chars: 0, dropped_entry_ids: [] }, request_id: 'req-inj' });
      }
      if (url.endsWith('/ai-tasks')) {
        return body({
          data: {
            task: {
              id: taskId, work_id: workId, chapter_id: chapterId, scope: 'chapter', tool: 'continue',
              agent_id: null, input_summary: { entry_ids: [] }, base_version: 0, status: 'queued',
              event_seq: 0, result_revision_set_id: null, error: null, attempts: 0,
              created_by: '99999999-9999-4999-8999-999999999999', created_at: timestamp, updated_at: timestamp
            }
          },
          request_id: 'req-task'
        });
      }
      return body({ data: {}, request_id: 'req-other' });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      localStorage.setItem('knowledge-injection', '1');
      renderPage(client());
      await screen.findByRole('heading', { name: '深链作品' });
      const entryId = crypto.randomUUID();
      generationSelectionStore.dispatch({ type: 'ADD', items: [{ entry_id: entryId, title: '世界观速记', entry_type: 'article' }] });

      const bar = await screen.findByTestId('generation-bar');
      expect(within(bar).getByTestId('generation-bar-list')).toHaveTextContent('将带入：世界观速记（article）');

      await userEvent.click(within(bar).getByRole('button', { name: '生成' }));
      // 生成成功后本轮选择被清空，确认条随之隐藏
      await waitFor(() => expect(generationSelectionStore.getState().items).toEqual([]));
      expect(screen.queryByTestId('generation-bar')).toBeNull();
      // 注入包解析请求已发出，且创建任务请求携带注入快照
      const createCall = fetchMock.mock.calls.map((call) => String(call[0])).find((url) => url.endsWith('/ai-tasks'));
      expect(createCall).toBeDefined();
      const init = fetchMock.mock.calls.find((call) => String(call[0]).endsWith('/ai-tasks'))?.[1] as RequestInit | undefined;
      const request = JSON.parse(String(init?.body)) as { input_summary: Record<string, unknown> };
      expect(request.input_summary).toMatchObject({ entry_ids: [entryId], knowledge_injection: { refs: [], total_chars: 0 } });
      // 卷 F 第五部：无 extras 时不新增字段，载荷与改造前一致
      expect(request.input_summary).not.toHaveProperty('extra_focus_ids');
      expect(request.input_summary).not.toHaveProperty('extra_entry_ids');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // 卷 F 第五部：推荐「加入生成」的 extras（entry → extra_entry_ids，character → extra_focus_ids）随任务下发
  it('carries recommendation extras in input_summary after 加入生成', async () => {
    const timestamp = new Date().toISOString();
    const body = (payload: unknown) => new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url.includes('/knowledge/injection')) {
        return body({ data: { refs: [], total_chars: 0, dropped_entry_ids: [] }, request_id: 'req-inj' });
      }
      if (url.endsWith('/ai-tasks')) {
        return body({
          data: {
            task: {
              id: crypto.randomUUID(), work_id: workId, chapter_id: chapterId, scope: 'chapter', tool: 'continue',
              agent_id: null, input_summary: { entry_ids: [] }, base_version: 0, status: 'queued',
              event_seq: 0, result_revision_set_id: null, error: null, attempts: 0,
              created_by: '99999999-9999-4999-8999-999999999999', created_at: timestamp, updated_at: timestamp
            }
          },
          request_id: 'req-task'
        });
      }
      return body({ data: {}, request_id: 'req-other' });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      localStorage.setItem('knowledge-injection', '1');
      renderPage(client());
      await screen.findByRole('heading', { name: '深链作品' });
      // 与推荐面板「加入生成」同一通路：entry 走 ADD_ENTRY，character 走 ADD_FOCUS
      const entryId = crypto.randomUUID();
      const focusId = crypto.randomUUID();
      generationExtrasStore.dispatch({
        type: 'ADD_ENTRY',
        item: {
          id: entryId, kind: 'entry', type: '设定', title: '推荐条目', preview: '', score: 0.8,
          reason: '相关', reason_detail: { primary: '相关', signals: [] },
          actions: ['cite', 'add_to_generation', 'open'], in_generation: false, downranked: false
        }
      });
      generationExtrasStore.dispatch({ type: 'ADD_FOCUS', id: focusId, label: '沈青' });

      const bar = await screen.findByTestId('generation-bar');
      await userEvent.click(within(bar).getByRole('button', { name: '生成' }));
      await waitFor(() => expect(generationSelectionStore.getState().items).toEqual([]));

      const init = fetchMock.mock.calls.find((call) => String(call[0]).endsWith('/ai-tasks'))?.[1] as RequestInit | undefined;
      const request = JSON.parse(String(init?.body)) as { input_summary: Record<string, unknown> };
      expect(request.input_summary).toMatchObject({
        entry_ids: [entryId],
        extra_entry_ids: [entryId],
        extra_focus_ids: [focusId],
        knowledge_injection: { refs: [], total_chars: 0 }
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('WorkbenchRoute W25a 剧情 P1 前半程开关', () => {
  beforeEach(() => localStorage.clear());

  it('三开关默认关闭：剧情页签不渲染伏笔/时间线/一致性入口', async () => {
    renderPage(client(), `/works/${workId}/write/${chapterId}?tab=plot&panel=recommend`);
    await screen.findByRole('heading', { name: '深链作品' });
    await screen.findByRole('button', { name: '新建空树' });
    expect(screen.queryByLabelText('剧情强化入口')).toBeNull();
    expect(screen.queryByRole('button', { name: '伏笔台账' })).toBeNull();
    expect(screen.queryByRole('button', { name: '时间线' })).toBeNull();
    expect(screen.queryByRole('button', { name: '一致性检查' })).toBeNull();
  });

  it('逐个开启只放行自身入口', async () => {
    localStorage.setItem('plot.timeline', '1');
    renderPage(client(), `/works/${workId}/write/${chapterId}?tab=plot&panel=recommend`);
    await screen.findByRole('heading', { name: '深链作品' });
    const entries = await screen.findByLabelText('剧情强化入口');
    expect(within(entries).getByRole('button', { name: '时间线' })).toBeInTheDocument();
    expect(within(entries).queryByRole('button', { name: '伏笔台账' })).toBeNull();
    expect(within(entries).queryByRole('button', { name: '一致性检查' })).toBeNull();
  });

  it('关闭态深链 panel=foreshadow 只提示未开启，不请求伏笔端点', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      urls.push(String(input));
      return new Response(JSON.stringify({ data: {}, request_id: 'req-w25a-off' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }));
    renderPage(client(), `/works/${workId}/write/${chapterId}?tab=manuscript&panel=foreshadow`);
    expect((await screen.findAllByText('伏笔台账未开启；可在设置里按作者开启灰度。')).length).toBeGreaterThan(0);
    expect(urls.some((url) => url.includes('/foreshadows'))).toBe(false);
    vi.unstubAllGlobals();
  });
});

describe('WorkbenchRoute F6 聊天室入口', () => {
  beforeEach(() => localStorage.clear());

  const chatRoomsFixture = (): NonNullable<WorkbenchClient['chatRooms']> => ({
    listRooms: vi.fn(async () => ({ rooms: [], total: 0 })),
    createRoom: vi.fn(),
    getRoom: vi.fn(),
    deleteRoom: vi.fn(),
    step: vi.fn(),
    continueRoom: vi.fn()
  }) as unknown as NonNullable<WorkbenchClient['chatRooms']>;

  it('开关默认关闭：剧情页签无聊天室入口，深链只提示未开启且不请求 chat-rooms', async () => {
    const chatRooms = chatRoomsFixture();
    renderPage({ ...client(), chatRooms }, `/works/${workId}/write/${chapterId}?tab=plot&panel=chatroom`);
    await screen.findByRole('heading', { name: '深链作品' });
    expect((await screen.findAllByText('聊天室未开启；可在设置里按作者开启灰度。')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: '聊天室' })).toBeNull();
    expect(chatRooms.listRooms).not.toHaveBeenCalled();
  });

  it('开启后剧情页签出现入口，点击在右栏打开发起会话界面', async () => {
    localStorage.setItem('plot.chatRoom', '1');
    const chatRooms = chatRoomsFixture();
    renderPage({ ...client(), chatRooms }, `/works/${workId}/write/${chapterId}?tab=plot&panel=recommend`);
    await screen.findByRole('heading', { name: '深链作品' });
    await screen.findByRole('button', { name: '新建空树' });
    const entries = await screen.findByLabelText('剧情强化入口');
    await userEvent.click(within(entries).getByRole('button', { name: '聊天室' }));

    expect(await screen.findByRole('heading', { name: '剧情推衍聊天室' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '新建会话' })).toBeInTheDocument();
    await waitFor(() => expect(chatRooms.listRooms).toHaveBeenCalledWith(workId));
  });
});

describe('WorkbenchRoute D-1=A 剧情节点「起草本章」归属', () => {
  beforeEach(() => localStorage.clear());

  const plotTreeId = crypto.randomUUID();
  const plotNodeId = crypto.randomUUID();
  const plotTree: PlotTree = {
    id: plotTreeId, work_id: workId, title: '主线', source: 'manual',
    schema_version: 1, version: 1, created_at: now, updated_at: now
  };
  const plotNode: PlotNode = {
    id: plotNodeId, title: '雨夜相遇', tree_id: plotTreeId, parent_id: null, sibling_order: 0,
    summary: null, content: '', attributes: {}, position: { x: 40, y: 40 }, group_id: null,
    origin: 'manual', created_at: now, updated_at: now
  };

  function plotClientWithNode(): NonNullable<WorkbenchClient['plot']> {
    return {
      fetchTree: vi.fn(async () => ({ tree: plotTree, nodes: [plotNode], links: [], groups: [] })),
      listAnchors: vi.fn(async () => ({ anchors: [] })),
      createNodeDraft: vi.fn(async () => ({ draft: { id: crypto.randomUUID() } }))
    } as unknown as NonNullable<WorkbenchClient['plot']>;
  }

  it('plot.nodeDraft 关闭（且粒度关）时节点菜单不注册起草命令', async () => {
    const plot = plotClientWithNode();
    renderPage({ ...client(), plot }, `/works/${workId}/write/${chapterId}?tab=plot&panel=recommend`);
    await screen.findByRole('heading', { name: '深链作品' });
    fireEvent.contextMenu(await screen.findByRole('button', { name: /雨夜相遇/ }));
    expect(screen.queryByRole('menu', { name: '剧情节点操作' })).toBeNull();
    expect(plot.createNodeDraft).not.toHaveBeenCalled();
  });

  it('仅 editor.selectionGranularity 打开时菜单可见，但「起草本章」不可用（不再借用粒度开关）', async () => {
    localStorage.setItem('editor.selectionGranularity', '1');
    const plot = plotClientWithNode();
    renderPage({ ...client(), plot }, `/works/${workId}/write/${chapterId}?tab=plot&panel=recommend`);
    await screen.findByRole('heading', { name: '深链作品' });
    fireEvent.contextMenu(await screen.findByRole('button', { name: /雨夜相遇/ }));
    expect(await screen.findByRole('menuitem', { name: /起草本章/ })).toBeDisabled();
    expect(plot.createNodeDraft).not.toHaveBeenCalled();
  });

  it('plot.nodeDraft 打开（粒度关）时「起草本章」可用并创建节点起草任务', async () => {
    localStorage.setItem('plot.nodeDraft', '1');
    const plot = plotClientWithNode();
    renderPage({ ...client(), plot }, `/works/${workId}/write/${chapterId}?tab=plot&panel=recommend`);
    await screen.findByRole('heading', { name: '深链作品' });
    fireEvent.contextMenu(await screen.findByRole('button', { name: /雨夜相遇/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /起草本章/ }));
    await waitFor(() => expect(plot.createNodeDraft).toHaveBeenCalledWith(workId, plotNodeId, { chapter_id: chapterId }));
  });
});

describe('WorkbenchRoute W19 工作台六项接入', () => {
  it('布局预设开启后渲染切换条，点击「改稿」切换右栏与宽度', async () => {
    localStorage.setItem('workbench.layout', '1');
    renderPage(client());
    await screen.findByRole('heading', { name: '深链作品' });
    const bar = await screen.findByRole('group', { name: '布局预设' });
    await userEvent.click(within(bar).getByRole('button', { name: '改稿' }));
    await waitFor(() => expect(screen.getByTestId('location').textContent).toContain('panel=pending'));
  });

  it('节奏底栏开启后显示本地统计，关闭时不渲染', async () => {
    localStorage.setItem('workbench.rhythm', '1');
    const { unmount } = renderPage(client());
    await screen.findByRole('heading', { name: '深链作品' });
    expect(await screen.findByLabelText('写作节奏')).toBeInTheDocument();
    unmount();
    localStorage.removeItem('workbench.rhythm');
    renderPage(client());
    await screen.findByRole('heading', { name: '深链作品' });
    expect(screen.queryByLabelText('写作节奏')).toBeNull();
  });

  it('关闭 editor.annotationLayer 时深链 panel=annotation 不请求聚合，只提示未开启', async () => {
    localStorage.setItem('editor.annotationLayer', '0');
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      urls.push(url);
      const data = url.includes('/annotations')
        ? { chapter_id: chapterId, chapter_version: 0, partial: false, truncated: false, annotations: [] }
        : { comments: [] };
      return new Response(JSON.stringify({ data, request_id: 'req-annotation-off' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }));
    const api = client();
    renderPage(api, `/works/${workId}/write/${chapterId}?tab=manuscript&panel=annotation`);
    // 与 e2e 保持一致：关闭态提示「批注功能未开启。」
    expect((await screen.findAllByText(/批注功能未开启。/)).length).toBeGreaterThan(0);
    // 关闭口径：不建插件、不发聚合请求（D04）
    expect(urls.some((url) => url.includes('/annotations'))).toBe(false);
    expect(screen.queryByRole('heading', { name: '批注' })).toBeNull();
    vi.unstubAllGlobals();
  });

  it('关闭 editor.annotationLayer 时深链 panel=annotation 不请求聚合，只提示未开启', async () => {
    localStorage.setItem('editor.annotationLayer', '0');
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      urls.push(url);
      const data = url.includes('/annotations')
        ? { chapter_id: chapterId, chapter_version: 0, partial: false, truncated: false, annotations: [] }
        : { comments: [] };
      return new Response(JSON.stringify({ data, request_id: 'req-annotation-off' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }));
    const api = client();
    renderPage(api, `/works/${workId}/write/${chapterId}?tab=manuscript&panel=annotation`);
    // 与 e2e 保持一致：关闭态提示「批注功能未开启。」
    expect((await screen.findAllByText(/批注功能未开启。/)).length).toBeGreaterThan(0);
    // 关闭口径：不建插件、不发聚合请求（D04）
    expect(urls.some((url) => url.includes('/annotations'))).toBe(false);
    expect(screen.queryByRole('heading', { name: '批注' })).toBeNull();
    vi.unstubAllGlobals();
  });
});

describe('WorkbenchPage 推荐上下文接线（D-4=B）', () => {
  const otherChapterId = crypto.randomUUID();
  const inChapter = {
    id: crypto.randomUUID(),
    name: '沈青',
    identity: null,
    aliases: [],
    last_appearance: { chapter_id: chapterId, chapter_title: '第一章', chapter_position: 0 }
  };
  const outOfChapter = {
    id: crypto.randomUUID(),
    name: '陆离',
    identity: null,
    aliases: [],
    last_appearance: { chapter_id: otherChapterId, chapter_title: '第二章', chapter_position: 1 }
  };

  function envelope(payload: unknown): Response {
    return new Response(JSON.stringify({ data: payload, request_id: 'req-rec-ctx' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  function stubFetch(characters: unknown[]): { fetchMock: Mock; urls: string[] } {
    const urls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      urls.push(url);
      if (url.includes('/characters/index')) {
        return envelope({
          work_id: workId, version: '1', thresholds: { semantic: 0.6, name: 0.7 }, characters
        });
      }
      if (url.includes('/knowledge/index')) {
        return envelope({ work_id: workId, version: '1', thresholds: { semantic: 0.6, name: 0.7 }, entries: [] });
      }
      if (url.endsWith('/recommend')) {
        return envelope({ req_id: 'server-req', items: [], pool_size: 0, degraded: false, reasons: [], empty_reason: 'no_hint' });
      }
      return envelope({});
    });
    return { fetchMock, urls };
  }

  function recommendBody(fetchMock: Mock): Record<string, unknown> {
    const call = fetchMock.mock.calls.find(([input]) => String(input).endsWith('/recommend'));
    expect(call).toBeDefined();
    return JSON.parse(String((call?.[1] as RequestInit | undefined)?.body)) as Record<string, unknown>;
  }

  it('场景有角色时请求体携带去重后的当前章节角色，text_window 为空', async () => {
    localStorage.setItem('knowledge.recommend', '1');
    const { fetchMock } = stubFetch([inChapter, outOfChapter, inChapter]);
    vi.stubGlobal('fetch', fetchMock);
    try {
      renderPage(client());
      await screen.findByRole('heading', { name: '深链作品' });
      await userEvent.click(await screen.findByRole('button', { name: /智能推荐/ }));
      await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/recommend'))).toBe(true));
      const body = recommendBody(fetchMock);
      expect(body.scene_character_ids).toEqual([inChapter.id]);
      expect(body.text_window).toBe('');
      expect(body.chapter_id).toBe(chapterId);
      expect(body.surface).toBe('editor');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('当前章节无已识别角色时保持空数组（与改造前一致）', async () => {
    localStorage.setItem('knowledge.recommend', '1');
    const { fetchMock } = stubFetch([outOfChapter]);
    vi.stubGlobal('fetch', fetchMock);
    try {
      renderPage(client());
      await screen.findByRole('heading', { name: '深链作品' });
      await userEvent.click(await screen.findByRole('button', { name: /智能推荐/ }));
      await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/recommend'))).toBe(true));
      const body = recommendBody(fetchMock);
      expect(body.scene_character_ids).toEqual([]);
      expect(body.text_window).toBe('');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('推荐开关关闭时不请求推荐与角色索引（改造前行为）', async () => {
    const { fetchMock, urls } = stubFetch([inChapter]);
    vi.stubGlobal('fetch', fetchMock);
    try {
      renderPage(client());
      await screen.findByRole('heading', { name: '深链作品' });
      expect(screen.getByText(/智能推荐未开启/)).toBeInTheDocument();
      expect(urls.some((url) => url.endsWith('/recommend'))).toBe(false);
      expect(urls.some((url) => url.includes('/characters/index'))).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('抽屉打开后以 surface=drawer 复用同一上下文请求推荐', async () => {
    localStorage.setItem('knowledge.recommend', '1');
    const { fetchMock } = stubFetch([inChapter, outOfChapter]);
    vi.stubGlobal('fetch', fetchMock);
    try {
      renderPage(client());
      await screen.findByRole('heading', { name: '深链作品' });
      await userEvent.click(await screen.findByRole('button', { name: '知识库' }));
      // 右栏推荐保持折叠不发请求，抽屉推荐条按 surface='drawer' 发起
      const drawerCall = () => fetchMock.mock.calls.find(([input, init]) =>
        String(input).endsWith('/recommend')
        && String((init as RequestInit | undefined)?.body ?? '').includes('"drawer"'));
      await waitFor(() => expect(drawerCall()).toBeDefined());
      const body = JSON.parse(String((drawerCall()?.[1] as RequestInit | undefined)?.body)) as Record<string, unknown>;
      expect(body.surface).toBe('drawer');
      expect(body.chapter_id).toBe(chapterId);
      expect(body.scene_character_ids).toEqual([inChapter.id]);
      // 右栏折叠条带未自动请求：抽屉只发一次推荐
      expect(fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/recommend'))).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
