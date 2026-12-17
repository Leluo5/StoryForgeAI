import { render, screen } from '@testing-library/react';
import type { EditorView } from 'prosemirror-view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContextMenuRequest } from '../plugins/context-menu';
import { EditorContextMenuHost, type EditorMenuHostDeps } from './context-menu-host';

// ───────────── M3c-14 T06：菜单宿主接入首次提示与耗时档位（SEL-09/SEL-10） ─────────────

const REQUEST: { payload: ContextMenuRequest; trigger: 'contextmenu' } = {
  payload: {
    snapshot: { from: 5, to: 25, text: '“你来了。”他说，“坐吧。”', baseVersion: 1 },
    coords: { top: 40, bottom: 40, left: 40, right: 40 },
  },
  trigger: 'contextmenu',
};

function fakeView(): EditorView {
  return {
    focus: vi.fn(),
    state: {
      doc: { content: { size: 100 } },
      selection: { from: 5, to: 25 },
      tr: { setSelection: vi.fn(() => ({})) },
    },
    dispatch: vi.fn(),
  } as unknown as EditorView;
}

function deps(overrides: Partial<EditorMenuHostDeps> = {}): EditorMenuHostDeps {
  return {
    workId: 'work-1',
    chapterId: 'chapter-1',
    readonly: false,
    saveState: 'saved',
    capabilities: { knowledge: true, recommend: true, roleMarks: true, aiMenu: true },
    getBaseVersion: () => 1,
    openCommentComposer: vi.fn(),
    showToast: vi.fn(),
    ...overrides,
  };
}

afterEach(() => {
  localStorage.clear();
});

describe('首次提示（selection.discover）', () => {
  it('开关开启时首次打开菜单提示一次，第二次不再提示', () => {
    const showToast = vi.fn();
    const menuDeps = deps({ showToast, selectionFlags: { semantic: true, entities: false, discover: true } });
    const view = fakeView();
    const { unmount } = render(
      <EditorContextMenuHost view={view} request={REQUEST} deps={menuDeps} onClose={vi.fn()} />
    );
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith('右键或划词可调用 AI', { durationMs: 4000 });
    unmount();

    // 再次进入（新宿主编排）不再提示：本机标记已写入
    render(<EditorContextMenuHost view={fakeView()} request={REQUEST} deps={deps({ showToast })} onClose={vi.fn()} />);
    expect(showToast).toHaveBeenCalledTimes(1);
  });

  it('开关关闭时不提示（回滚口径，SEL-09）', () => {
    const showToast = vi.fn();
    render(
      <EditorContextMenuHost
        view={fakeView()}
        request={REQUEST}
        deps={deps({ showToast, selectionFlags: { semantic: true, entities: false, discover: false } })}
        onClose={vi.fn()}
      />
    );
    expect(showToast).not.toHaveBeenCalled();
    expect(localStorage.getItem('selection.hintSeen')).toBeNull();
  });
});

describe('耗时档位标注（SEL-10）', () => {
  it('开关开启时 AI 动作标注档位（润色 → 约 5–20 秒）', () => {
    render(
      <EditorContextMenuHost
        view={fakeView()}
        request={REQUEST}
        deps={deps({ selectionFlags: { semantic: true, entities: false, discover: true } })}
        onClose={vi.fn()}
      />
    );
    // 润色（及语义推荐的「改语气」）标注中档耗时
    expect(screen.getAllByText('约 5–20 秒').length).toBeGreaterThan(0);
  });

  it('开关关闭时不标注档位', () => {
    render(
      <EditorContextMenuHost
        view={fakeView()}
        request={REQUEST}
        deps={deps({ selectionFlags: { semantic: true, entities: false, discover: false } })}
        onClose={vi.fn()}
      />
    );
    expect(screen.queryByText('约 5–20 秒')).toBeNull();
  });
});
