// 工作台布局集成单测：断点渲染、480 下限、抽屉互斥让路与恢复（TC-LAY-001~003 的单元层）
// 真源：跨面协议 §二 §三；布局避让 §三 §五；验收用例 TC-LAY-001~003。

import 'fake-indexeddb/auto';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chapter, TreeResponse } from '@storyforge/contracts';
import { createEmptyDocument } from '@storyforge/editor-schema';
import { WorkbenchRoute, type WorkbenchClient } from '../workbench-page';

// 右栏生成态条带会拉本章任务列表；本文件不验收条带内容，统一返回空列表
vi.mock('../../ai/ai-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../ai/ai-client')>();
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
    id: workId, author_id: crypto.randomUUID(), title: '布局作品', description: '', status: 'active',
    is_public: true, access_code: '',
    created_at: now, updated_at: now
  },
  volumes: [{ id: volumeId, work_id: workId, title: '第一卷', position: 0 }],
  chapters: [{ id: chapterId, work_id: workId, volume_id: volumeId, title: '第一章', position: 0, version: 0, content_hash: 'a'.repeat(64) }]
};

function client(): WorkbenchClient {
  return {
    getTree: vi.fn().mockResolvedValue(tree),
    createVolume: vi.fn(), renameVolume: vi.fn(), reorderVolumes: vi.fn(),
    createChapter: vi.fn(), renameChapter: vi.fn(), reorderChapters: vi.fn(),
    getChapter: vi.fn().mockResolvedValue(chapter), saveChange: vi.fn(),
    plot: { fetchTree: vi.fn(async () => ({ tree: null, nodes: [], links: [], groups: [] })) } as unknown as NonNullable<WorkbenchClient['plot']>
  };
}

function setViewport(width: number): void {
  window.innerWidth = width;
  window.dispatchEvent(new Event('resize'));
}

function renderPage(api: WorkbenchClient) {
  return render(
    <MemoryRouter initialEntries={[`/works/${workId}/write/${chapterId}?tab=manuscript&panel=recommend`]}>
      <Routes>
        <Route path="/works/:workId/write/:chapterId" element={<WorkbenchRoute client={api} />} />
      </Routes>
    </MemoryRouter>
  );
}

function workbench(container: HTMLElement): HTMLElement {
  const node = container.querySelector<HTMLElement>('.workbench');
  if (!node) throw new Error('workbench 未渲染');
  return node;
}

beforeAll(() => {
  Range.prototype.getClientRects = (): DOMRectList => ({
    length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator]
  }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event('close')); };
  window.matchMedia = (media: string) => ({
    matches: false, media, onchange: null,
    addEventListener: () => undefined, removeEventListener: () => undefined,
    addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false
  }) as unknown as MediaQueryList;
});

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('storyforge-theme', 'light');
  setViewport(1440);
});

describe('工作台布局引擎接入', () => {
  it('≥1440：左右并排，编辑器实宽 = 视口 − 固定壳 − 左栏 − 右栏', async () => {
    const view = renderPage(client());
    await screen.findByRole('heading', { name: '布局作品' });
    const root = workbench(view.container);
    expect(root.dataset.band).toBe('wide');
    expect(root.dataset.leftMode).toBe('docked');
    expect(root.dataset.rightMode).toBe('docked');
    // 1440 − 64（共享导航壳）− 264（左栏）− 280（右栏）
    expect(root.dataset.editorWidth).toBe('832');
  });

  it('<1280：右栏改浮层，编辑器不被挤到 480 以下（TC-LAY-002）', async () => {
    setViewport(1100);
    const view = renderPage(client());
    await screen.findByRole('heading', { name: '布局作品' });
    await waitFor(() => expect(view.container.querySelector('.ProseMirror')).not.toBeNull());
    const root = workbench(view.container);
    expect(root.dataset.band).toBe('narrow');
    // 窄屏首屏不自动弹浮层：右栏为关闭态，但形态是 overlay（触发按钮可见）
    expect(root.dataset.rightMode).toBe('closed');
    expect(root.dataset.rightOverlay).toBe('true');
    expect(Number(root.dataset.editorWidth)).toBeGreaterThanOrEqual(480);

    // 打开右栏浮层：非模态（编辑器仍在文档内），Esc 关闭
    await userEvent.click(screen.getByRole('button', { name: '打开推荐' }));
    const overlay = await screen.findByRole('dialog', { name: '推荐' });
    expect(overlay).toBeVisible();
    expect(workbench(view.container).dataset.rightMode).toBe('overlay');
    expect(view.container.querySelector('.ProseMirror')).not.toBeNull();
    expect(screen.getByTestId('right-overlay-scrim')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '推荐' })).toBeNull());
    expect(view.container.querySelector('.ProseMirror')).not.toBeNull();
  });

  // W4 出入场对称：关闭后 closing 态保留 DOM 播退场（is-closing），150ms 定时器兜底卸载
  it('右栏浮层关闭后保留 DOM 播退场，定时后卸载', async () => {
    setViewport(1100);
    const view = renderPage(client());
    await screen.findByRole('heading', { name: '布局作品' });
    await userEvent.click(screen.getByRole('button', { name: '打开推荐' }));
    await screen.findByRole('dialog', { name: '推荐' });
    // 退场态只活 150ms，而 userEvent.click 收尾有两次真实 setTimeout(0) 跳转（库尾随 wait + RTL drain），
    // 高负载下会晚于卸载定时器：关闭改用 act 内同步派发的 fireEvent.click，断言在定时器之前落定（TS-07）
    fireEvent.click(screen.getByRole('button', { name: '关闭右侧面板' }));
    // 退场态：面板与遮罩同步带 is-closing、仍在 DOM（aria-hidden 隐藏于可访问性树，用容器查询断言）
    const closing = view.container.querySelector<HTMLElement>('.workbench-right.is-overlay-panel');
    if (!closing) throw new Error('退场中的浮层未保留');
    expect(closing.classList.contains('is-closing')).toBe(true);
    expect(screen.getByTestId('right-overlay-scrim').classList.contains('is-closing')).toBe(true);
    expect(closing.getAttribute('aria-hidden')).toBe('true');
    // 定时器兜底卸载（jsdom 不派发 animationend，不能依赖事件）
    await waitFor(() => expect(view.container.querySelector('.workbench-right.is-overlay-panel')).toBeNull());
    expect(screen.queryByTestId('right-overlay-scrim')).toBeNull();
    expect(view.container.querySelector('.ProseMirror')).not.toBeNull();
  });

  // W4 出入场对称：退场中重新打开必须取消退场，浮层恢复且 150ms 后不卸载
  it('退场中重新打开右栏浮层：取消退场并保持可见', async () => {
    setViewport(1100);
    const view = renderPage(client());
    await screen.findByRole('heading', { name: '布局作品' });
    await userEvent.click(screen.getByRole('button', { name: '打开推荐' }));
    await screen.findByRole('dialog', { name: '推荐' });
    // 同上：同步派发关闭，退场态断言不与 150ms 卸载定时器赛跑（TS-07）
    fireEvent.click(screen.getByRole('button', { name: '关闭右侧面板' }));
    // closing 态对可访问性树隐藏，用容器查询断言 is-closing
    const closing = view.container.querySelector<HTMLElement>('.workbench-right.is-overlay-panel');
    if (!closing) throw new Error('退场中的浮层未保留');
    expect(closing.classList.contains('is-closing')).toBe(true);
    // 退场窗口（150ms）内重开：同步派发保证落在窗口内（userEvent 的跳转可能越窗，退化成全新打开而空过取消路径）；
    // 取消退场、复位 is-closing（aria-hidden 同步移除，role 查询恢复可用）
    fireEvent.click(screen.getByRole('button', { name: '打开推荐' }));
    const reopened = screen.getByRole('dialog', { name: '推荐' });
    expect(reopened.classList.contains('is-closing')).toBe(false);
    expect(reopened.getAttribute('aria-hidden')).toBeNull();
    // 越过原定时器时点后浮层仍在（退场定时器已被取消）。被测行为本身是「一段时间后仍可见」，属 §4.1 允许的时间断言；
    // 在 act 内等待：点击排下的 0ms 定时器（持久化 / 编辑器宽度重算）落在等待区间里，统一在 act 退出时冲刷，避免 act 外更新告警
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 250)); });
    expect(screen.getByRole('dialog', { name: '推荐' })).toBeVisible();
    expect(view.container.querySelector('.ProseMirror')).not.toBeNull();
  });

  it('任意断点下编辑器实宽不低于 480（含 768 收左栏仅图标）', async () => {
    const view = renderPage(client());
    await screen.findByRole('heading', { name: '布局作品' });
    for (const width of [1440, 1280, 1100, 900, 768]) {
      setViewport(width);
      await waitFor(() => expect(Number(workbench(view.container).dataset.editorWidth)).toBeGreaterThanOrEqual(480));
    }
    // 768：② 左栏收为仅图标，右栏形态为浮层
    setViewport(768);
    await waitFor(() => expect(workbench(view.container).dataset.leftMode).toBe('strip'));
    expect(workbench(view.container).dataset.rightOverlay).toBe('true');
  });

  it('TC-LAY-001 / TC-LAY-003：打开知识库抽屉右栏让为条带，关闭后恢复展开', async () => {
    setViewport(1280);
    const view = renderPage(client());
    await screen.findByRole('heading', { name: '布局作品' });
    expect(workbench(view.container).dataset.rightMode).toBe('docked');

    await userEvent.click(screen.getByRole('button', { name: '知识库' }));
    await waitFor(() => expect(workbench(view.container).dataset.rightMode).toBe('strip'));
    expect(view.container.querySelector('.workbench-right.is-strip')).not.toBeNull();

    await userEvent.click(screen.getByRole('button', { name: '关闭知识库' }));
    await waitFor(() => expect(workbench(view.container).dataset.rightMode).toBe('docked'));
  });

  it('layoutMode 选择持久化到 wb.right.layoutMode，并强制右栏浮层', async () => {
    const view = renderPage(client());
    await screen.findByRole('heading', { name: '布局作品' });
    await userEvent.selectOptions(screen.getByLabelText('右侧面板布局模式'), 'overlay');
    expect(localStorage.getItem('wb.right.layoutMode')).toBe('overlay');
    await waitFor(() => expect(workbench(view.container).dataset.rightMode).toBe('overlay'));
    expect(await screen.findByRole('dialog', { name: '推荐' })).toBeVisible();
  });
});
