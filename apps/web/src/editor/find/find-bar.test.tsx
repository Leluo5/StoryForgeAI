import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { history } from 'prosemirror-history';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { parseDocument } from '@storyforge/editor-schema';
import { FindBar } from './find-bar';
import { resetUndoBarForTest } from '../undo/undo-bar';

let view: EditorView | undefined;

function createView(): EditorView {
  const host = window.document.createElement('div');
  window.document.body.appendChild(host);
  view = new EditorView(host, {
    state: EditorState.create({
      doc: parseDocument({
        type: 'doc',
        content: [
          { type: 'paragraph', attrs: { pid: '11111111-1111-4111-8111-111111111111' }, content: [{ type: 'text', text: '林墨走进客栈，林墨抬头。' }] },
          { type: 'paragraph', attrs: { pid: '22222222-2222-4222-8222-222222222222' }, content: [{ type: 'text', text: '林墨又遇见林墨。' }] }
        ]
      }),
      plugins: [history()]
    })
  });
  return view;
}

afterEach(() => {
  if (view) {
    view.dom.remove();
    view.destroy();
  }
  view = undefined;
  resetUndoBarForTest();
});

function renderBar(overrides: Partial<Parameters<typeof FindBar>[0]> = {}) {
  const editor = createView();
  const onClose = vi.fn();
  const onSnapshot = vi.fn();
  const onNotify = vi.fn();
  const element = (docVersion = 1, replaceDisabledReason?: string) => (
    <FindBar
      open
      replaceOpen
      view={editor}
      docVersion={docVersion}
      {...(replaceDisabledReason ? { replaceDisabledReason } : {})}
      onClose={onClose}
      onReplaceOpenChange={vi.fn()}
      onSnapshot={onSnapshot}
      onQueryChange={vi.fn()}
      onNotify={onNotify}
      {...overrides}
    />
  );
  const utils = render(element());
  return { editor, onClose, onSnapshot, onNotify, element, ...utils };
}

describe('FindBar (W1 5b)', () => {
  it('shows current/total, navigates and replaces the current match', async () => {
    const { editor, onNotify, element, rerender } = renderBar();
    await userEvent.type(screen.getByLabelText('查找内容'), '林墨');
    await waitFor(() => expect(screen.getByText('1/4')).toBeInTheDocument());

    await userEvent.click(screen.getByRole('button', { name: '下一个命中' }));
    expect(screen.getByText('2/4')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '上一个命中' }));
    expect(screen.getByText('1/4')).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('替换内容'), '苏晚');
    await userEvent.click(screen.getByRole('button', { name: '替换当前' }));
    expect(editor.state.doc.textContent).toContain('苏晚走进客栈');
    expect(onNotify).toHaveBeenCalledWith('已替换 1 处');

    // 宿主在正文变化后递增 docVersion，查找条自动重查；替换后停在下一个命中
    rerender(element(2));
    await waitFor(() => expect(screen.getByText('2/3')).toBeInTheDocument());
  });

  it('requires confirmation before replacing all', async () => {
    const { editor, rerender, element } = renderBar();
    await userEvent.type(screen.getByLabelText('查找内容'), '林墨');
    await waitFor(() => expect(screen.getByText('1/4')).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: '全部替换' }));
    expect(screen.getByRole('dialog', { name: '确认全部替换' })).toHaveTextContent('将替换 4 处');
    await userEvent.click(screen.getByRole('button', { name: '确认替换' }));
    expect(editor.state.doc.textContent).not.toContain('林墨');
    rerender(element(2));
    await waitFor(() => expect(screen.getByText('0/0')).toBeInTheDocument());
  });

  it('disables replacement with a reason in read-only/conflict states but keeps search available', async () => {
    renderBar({ replaceDisabledReason: '只读章节不可替换' });
    await userEvent.type(screen.getByLabelText('查找内容'), '林墨');
    await waitFor(() => expect(screen.getByText('1/4')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: '替换当前' })).toBeDisabled();
    expect(screen.getByText('只读章节不可替换')).toBeInTheDocument();
  });

  it('reports an invalid regular expression without running the search', async () => {
    renderBar();
    await userEvent.click(screen.getByRole('button', { name: '选项' }));
    await userEvent.click(screen.getByLabelText('正则'));
    fireEvent.change(screen.getByLabelText('查找内容'), { target: { value: '([' } });
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
  });

  it('closes on Escape from the search input', async () => {
    const { onClose } = renderBar();
    const input = screen.getByLabelText('查找内容');
    await userEvent.type(input, '林墨');
    await userEvent.type(input, '{Escape}');
    expect(onClose).toHaveBeenCalled();
  });

  it('shows the work-level replace entry only when the host provides it (W4 6g)', async () => {
    const onOpenWorkReplace = vi.fn();
    const { rerender, element } = renderBar({ onOpenWorkReplace });
    await userEvent.click(screen.getByRole('button', { name: '全书替换' }));
    expect(onOpenWorkReplace).toHaveBeenCalled();
    rerender(element(1));
    expect(screen.queryByRole('button', { name: '全书替换' })).toBeInTheDocument();
  });
});
