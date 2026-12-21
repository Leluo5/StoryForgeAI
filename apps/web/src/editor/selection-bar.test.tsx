import { beforeAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { parseDocument, schema } from '@storyforge/editor-schema';
import type { EditorMenuHostDeps } from './context-menu/context-menu-host';
import { SelectionBar } from './selection-bar';

// ───────────────────────────── 划词浮条渲染（T27/D21） ─────────────────────────────
// 4 个高频动作 + 更多 → 同构菜单；禁用矩阵下不渲染。

beforeAll(() => {
  Range.prototype.getClientRects = (): DOMRectList => ({
    length: 0,
    item: () => null,
    [Symbol.iterator]: [][Symbol.iterator]
  }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

function createView(): EditorView {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const doc = parseDocument({
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: '一段足够长的选区文字' }] }]
  });
  const view = new EditorView(host, { state: EditorState.create({ schema, doc }) });
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 7)));
  return view;
}

function menuDeps(startAiTask = vi.fn().mockResolvedValue(true), overrides: Partial<EditorMenuHostDeps> = {}): EditorMenuHostDeps {
  return {
    workId: 'w1',
    chapterId: 'c1',
    readonly: false,
    saveState: 'saved',
    capabilities: { knowledge: false, recommend: false, roleMarks: false, aiMenu: true },
    getBaseVersion: () => 5,
    openCommentComposer: vi.fn(),
    showToast: vi.fn(),
    startAiTask,
    ...overrides
  };
}

const coords = { top: 200, bottom: 218, left: 120, right: 220 };

describe('SelectionBar（T27）', () => {
  it('渲染 4 个高频动作，点击润色发起 polish 任务', () => {
    const view = createView();
    const startAiTask = vi.fn().mockResolvedValue(true);
    const onDismiss = vi.fn();
    render(<SelectionBar view={view} menu={menuDeps(startAiTask)} coords={coords} onDismiss={onDismiss} onMore={vi.fn()} />);

    const toolbar = screen.getByRole('toolbar', { name: '划词快捷操作' });
    expect(toolbar).toBeInTheDocument();
    // W22：AI 动作带耗时档位「中」（只显示档位，不暴露秒数）
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
      '润色中',
      '扩写中',
      '缩写中',
      '改写中',
      '更多'
    ]);

    fireEvent.click(screen.getByRole('button', { name: '润色' }));
    expect(startAiTask).toHaveBeenCalledWith(expect.objectContaining({ mode: 'polish', from: 1, to: 7, baseVersion: 5 }));
    expect(onDismiss).toHaveBeenCalled();
    view.destroy();
  });

  it('缩写以 0.6 倍发起 condense', () => {
    const view = createView();
    const startAiTask = vi.fn().mockResolvedValue(true);
    render(<SelectionBar view={view} menu={menuDeps(startAiTask)} coords={coords} onDismiss={vi.fn()} onMore={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: '缩写' }));
    expect(startAiTask).toHaveBeenCalledWith(expect.objectContaining({ mode: 'condense', ratio: 0.6 }));
    view.destroy();
  });

  it('「更多」触发同构菜单入口；未提供时不渲染', () => {
    const view = createView();
    const onMore = vi.fn();
    const { unmount } = render(
      <SelectionBar view={view} menu={menuDeps()} coords={coords} onDismiss={vi.fn()} onMore={onMore} />
    );
    fireEvent.click(screen.getByRole('button', { name: /更多操作/ }));
    expect(onMore).toHaveBeenCalled();
    unmount();

    render(<SelectionBar view={view} menu={menuDeps()} coords={coords} onDismiss={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /更多操作/ })).toBeNull();
    view.destroy();
  });

  it('只读或 aiMenu 关闭时不渲染浮条（D21 禁用矩阵）', () => {
    const view = createView();
    const { container, unmount } = render(
      <SelectionBar view={view} menu={menuDeps(undefined, { readonly: true })} coords={coords} onDismiss={vi.fn()} />
    );
    expect(container).toBeEmptyDOMElement();
    unmount();

    render(
      <SelectionBar
        view={view}
        menu={menuDeps(undefined, { capabilities: { knowledge: false, recommend: false, roleMarks: false, aiMenu: false } })}
        coords={coords}
        onDismiss={vi.fn()}
      />
    );
    expect(screen.queryByRole('toolbar')).toBeNull();
    view.destroy();
  });

  it('窗口尺寸不变的 resize（滚动条/视觉视口抖动）不收起，真实缩放才收起（§3.2）', () => {
    const view = createView();
    const onDismiss = vi.fn();
    render(<SelectionBar view={view} menu={menuDeps()} coords={coords} onDismiss={onDismiss} />);

    // 滚动条出现/消失只改变布局视口，窗口尺寸不变 → 不算作者缩放
    fireEvent(window, new Event('resize'));
    expect(onDismiss).not.toHaveBeenCalled();

    const resizeTo = (width: number): void => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    };
    resizeTo(window.innerWidth - 120);
    fireEvent(window, new Event('resize'));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    view.destroy();
  });

  it('滚动时收起（§3.2 不重定位直接关）', () => {
    const view = createView();
    const onDismiss = vi.fn();
    render(<SelectionBar view={view} menu={menuDeps()} coords={coords} onDismiss={onDismiss} />);

    fireEvent.scroll(window);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    view.destroy();
  });
});
