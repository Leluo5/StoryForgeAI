import { describe, it, expect, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { parseDocument, schema } from '@storyforge/editor-schema';
import { UndoBar } from './undo-bar-view';
import { dismissUndoBar, resetUndoBarForTest, showUndoBar, type UndoToken } from './undo-bar';

// ───────────────────── 撤销条视图回归（T31） ─────────────────────
// 场景来源：M-Ed-1 E2E TC-ED-MENU-10 暴露 dispatch 抛
// 「Selection passed to setSelection must point at the current document」。

function createView(): EditorView {
  const host = document.createElement('div');
  document.body.appendChild(host);
  return new EditorView(host, {
    state: EditorState.create({
      schema,
      doc: parseDocument({
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '一段用于撤销回归的正文。' }] }]
      })
    })
  });
}

/** 在当前文档上应用 addMark，返回命令层同构的 UndoToken */
function applyBold(view: EditorView): UndoToken {
  const before = view.state.doc;
  const tr = view.state.tr.addMark(1, before.content.size - 1, schema.mark('strong'));
  const steps = tr.steps;
  view.dispatch(tr);
  return { label: '撤销加粗', before, after: view.state.doc, steps };
}

afterEach(() => {
  dismissUndoBar();
  resetUndoBarForTest();
});

describe('UndoBar 视图（§3.13 + TC-ED-MENU-10）', () => {
  it('点撤销按反向事务还原格式，不抛选区 RangeError', () => {
    const view = createView();
    const token = applyBold(view);
    expect(view.dom.querySelector('strong')).not.toBeNull();

    render(<UndoBar view={view} />);
    act(() => showUndoBar(token));
    fireEvent.click(screen.getByRole('button', { name: /^撤销$/ }));

    expect(view.dom.querySelector('strong')).toBeNull();
    view.destroy();
  });

  it('期间文档被改动时提示无法撤销且不改动正文', () => {
    const view = createView();
    const token = applyBold(view);
    // 模拟撤销条显示期间的其他写入（文档不再等于 token.after）
    view.dispatch(view.state.tr.insertText('追加', view.state.doc.content.size - 1));

    render(<UndoBar view={view} />);
    act(() => showUndoBar(token));
    fireEvent.click(screen.getByRole('button', { name: /^撤销$/ }));

    expect(view.dom.querySelector('strong')).not.toBeNull();
    expect(view.dom.textContent).toContain('追加');
    view.destroy();
  });

  it('关闭后保留文案播退场，定时后卸载（W4 T3 出入场对称）', async () => {
    const view = createView();
    const token = applyBold(view);

    render(<UndoBar view={view} />);
    act(() => showUndoBar(token));
    expect(screen.getByRole('status', { name: '撤销提示' })).toHaveTextContent('撤销加粗');

    act(() => dismissUndoBar());
    // 退场态：仍在 DOM、带 is-closing、文案保留（store 侧 token 已清空）
    const bar = screen.getByRole('status', { name: '撤销提示' });
    expect(bar.classList.contains('is-closing')).toBe(true);
    expect(bar).toHaveTextContent('撤销加粗');

    // 定时器兜底卸载（jsdom 不派发 animationend，不能依赖事件）
    await waitFor(() => expect(screen.queryByRole('status', { name: '撤销提示' })).toBeNull());
    view.destroy();
  });

  it('退场中再来新条：取消退场并以新文案入场', () => {
    const view = createView();
    const token = applyBold(view);

    render(<UndoBar view={view} />);
    act(() => showUndoBar(token));
    act(() => dismissUndoBar());
    expect(screen.getByRole('status', { name: '撤销提示' }).classList.contains('is-closing')).toBe(true);

    act(() => showUndoBar({ ...token, label: '撤销倾斜' }));
    const bar = screen.getByRole('status', { name: '撤销提示' });
    expect(bar.classList.contains('is-closing')).toBe(false);
    expect(bar).toHaveTextContent('撤销倾斜');
    view.destroy();
  });
});
