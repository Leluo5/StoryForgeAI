import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseDocument, schema } from '@storyforge/editor-schema';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClipboardLike, SelectionSnapshot } from '../types';
import { buildCommandContext } from '../commands/context';
import { createCommandRegistry } from '../commands/registry';
import { buildCommandTree } from '../commands/tree';
import { createEditCommands, selectionToMarkdown } from '../commands';
import { createExportCommands } from '../commands/export';
import { createContextMenuPlugin } from '../plugins/context-menu';
import { EditorContextMenuPortal, type PortalAnchor } from './portal';

// ───────────── M-Ed-1 集成测试（T16 · I-01~I-08，jsdom + ProseMirror） ─────────────
// 真源：组件测试用例 §五 集成用例 + 交互细则 §3.1 打开 / §3.4 关闭 / §3.7 动作。
// 用真实 EditorView + 菜单插件 + Portal + 命令注册表串起「右键 → 快照 → 菜单 → 事务」全链路。

const SELECTION_FROM = 5;
const SELECTION_TO = 25;
/** 30 个汉字，保证 5–25 是合法选区 */
const TEXT = '一二三四五六七八九十'.repeat(3);
const FIXTURE = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: TEXT }] }] };

const registry = createCommandRegistry([...createEditCommands(), ...createExportCommands()]);

const capabilities = { knowledge: true, recommend: false, roleMarks: true, aiMenu: false };

interface HarnessProps {
  readOnly?: boolean;
  clipboard: ClipboardLike;
  onReady: (view: EditorView) => void;
}

/**
 * 集成夹具：挂载真实 ProseMirror 编辑器 + 菜单插件 + Portal。
 * - 右键 → 插件采集快照与坐标 → Portal 打开
 * - 打开期间选区塌陷 → 自动关闭（§3.4）
 * - 执行项 → 走真实命令（edit / export）
 */
function Harness({ readOnly = false, clipboard, onReady }: HarnessProps) {
  const editorHost = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const openRef = useRef(false);
  const [menu, setMenu] = useState<{
    anchor: PortalAnchor | null;
    snapshot: SelectionSnapshot | null;
  }>({ anchor: null, snapshot: null });

  const close = useCallback(() => {
    openRef.current = false;
    setMenu({ anchor: null, snapshot: null });
  }, []);

  useEffect(() => {
    const host = editorHost.current;
    if (!host) return undefined;
    const plugin = createContextMenuPlugin({
      getBaseVersion: () => 1,
      onRequestMenu: ({ snapshot, coords }) => {
        openRef.current = true;
        setMenu({
          snapshot,
          anchor: {
            rect: { top: coords.top, bottom: coords.bottom, left: coords.left, right: coords.right },
            size: { width: 260, height: 380 },
            viewport: { width: 1024, height: 768 },
          },
        });
      },
    });
    const view = new EditorView(host, {
      state: EditorState.create({ schema, doc: parseDocument(FIXTURE), plugins: [plugin] }),
      dispatchTransaction(transaction) {
        const next = view.state.apply(transaction);
        view.updateState(next);
        // I-06：菜单打开期间选区塌陷 → 关闭且不执行动作（§3.4）
        if (openRef.current && next.selection.empty) {
          openRef.current = false;
          setMenu({ anchor: null, snapshot: null });
        }
      },
    });
    viewRef.current = view;
    onReady(view);
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  const groups = useMemo(() => {
    if (!menu.snapshot) return [];
    const ctx = buildCommandContext({
      snapshot: menu.snapshot,
      readonly: readOnly,
      saveState: 'saved',
      aiTaskRunning: false,
      capabilities,
    });
    return buildCommandTree(ctx, registry);
  }, [menu.snapshot, readOnly]);

  const handleInvoke = useCallback(
    (item: { id: string; label: string }) => {
      const view = viewRef.current;
      if (!view || !menu.snapshot) return;
      const command = registry.get(item.id as Parameters<typeof registry.get>[0]);
      if (!command) return;
      const ctx = buildCommandContext({
        snapshot: menu.snapshot,
        readonly: readOnly,
        saveState: 'saved',
        aiTaskRunning: false,
        capabilities,
        host: {
          view,
          workId: 'work-1',
          chapterId: 'chapter-1',
          openCommentComposer: vi.fn(),
          showToast: vi.fn(),
          clipboard,
        },
      });
      void command.run(ctx);
    },
    [menu.snapshot, readOnly, clipboard]
  );

  return (
    <div>
      <div ref={editorHost} role="textbox" aria-label="集成测试正文" />
      {/* 快照断言出口（I-01） */}
      <output data-testid="snapshot-from">{menu.snapshot?.from ?? ''}</output>
      <output data-testid="snapshot-to">{menu.snapshot?.to ?? ''}</output>
      <output data-testid="snapshot-text">{menu.snapshot?.text ?? ''}</output>
      <EditorContextMenuPortal
        open={menu.snapshot !== null && menu.anchor !== null}
        anchor={menu.anchor}
        snapshot={menu.snapshot}
        groups={groups}
        onClose={close}
        onInvoke={handleInvoke}
        onRestoreFocus={() => viewRef.current?.focus()}
      />
    </div>
  );
}

function makeClipboard(): ClipboardLike & {
  writeTextMock: ReturnType<typeof vi.fn>;
  readTextMock: ReturnType<typeof vi.fn>;
} {
  const writeTextMock = vi.fn(async () => undefined);
  const readTextMock = vi.fn(async () => '');
  return { writeText: writeTextMock, readText: readTextMock, writeTextMock, readTextMock };
}

/** 挂载夹具并返回真实 EditorView */
function setup(readOnly = false): { view: EditorView; clipboard: ReturnType<typeof makeClipboard> } {
  let view: EditorView | undefined;
  const clipboard = makeClipboard();
  render(<Harness readOnly={readOnly} clipboard={clipboard} onReady={(v) => { view = v; }} />);
  if (!view) throw new Error('EditorView 未就绪');
  return { view, clipboard };
}

/** 选中 5–25 并派发右键事件 */
function openMenuAtSelection(view: EditorView): void {
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, SELECTION_FROM, SELECTION_TO)));
  fireEvent.contextMenu(view.dom, { clientX: 300, clientY: 200 });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('M-Ed-1 选区菜单集成（I-01~I-08）', () => {
  it('I-01: 右键打开菜单于 portal，快照 from/to/text 与选区一致', () => {
    const { view } = setup();
    // 先让视图渲染出文本节点，选区才有真实坐标
    openMenuAtSelection(view);

    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.getByTestId('snapshot-from').textContent).toBe(String(SELECTION_FROM));
    expect(screen.getByTestId('snapshot-to').textContent).toBe(String(SELECTION_TO));
    expect(screen.getByTestId('snapshot-text').textContent).toBe(view.state.doc.textBetween(SELECTION_FROM, SELECTION_TO, '\n', '\n'));
  });

  it('I-02: 菜单打开时派发 scroll → 关闭且文档未变', () => {
    const { view } = setup();
    openMenuAtSelection(view);
    const before = view.state.doc;
    fireEvent.scroll(document);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(view.state.doc.eq(before)).toBe(true);
  });

  it('I-03: 执行 edit.bold → 选区加粗、菜单关闭、编辑器恢复焦点', async () => {
    const { view } = setup();
    openMenuAtSelection(view);
    fireEvent.click(screen.getByRole('menuitem', { name: /加粗/ }));

    await waitFor(() => {
      expect(view.state.doc.rangeHasMark(SELECTION_FROM, SELECTION_TO, schema.marks.strong!)).toBe(true);
    });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(view.hasFocus()).toBe(true);
  });

  it('I-04: 执行 export.copyMarkdown → 剪贴板收到 editor-schema 序列化结果', async () => {
    const { view, clipboard } = setup();
    openMenuAtSelection(view);
    const snapshot: SelectionSnapshot = {
      from: SELECTION_FROM,
      to: SELECTION_TO,
      text: view.state.doc.textBetween(SELECTION_FROM, SELECTION_TO, '\n', '\n'),
      baseVersion: 1,
    };
    const expected = selectionToMarkdown(view, snapshot);
    expect(expected).not.toBeNull();

    fireEvent.click(screen.getByRole('menuitem', { name: /复制 Markdown/ }));
    await waitFor(() => expect(clipboard.writeTextMock).toHaveBeenCalledTimes(1));
    expect(clipboard.writeTextMock).toHaveBeenCalledWith(expected);
  });

  it('I-05: 输入法组合中派发右键不打开菜单，也不中断组合', () => {
    const { view } = setup();
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, SELECTION_FROM, SELECTION_TO)));
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 });
    Object.defineProperty(event, 'isComposing', { value: true });
    view.dom.dispatchEvent(event);

    expect(screen.queryByRole('menu')).toBeNull();
    // 选区未被破坏
    expect(view.state.selection.from).toBe(SELECTION_FROM);
    expect(view.state.selection.to).toBe(SELECTION_TO);
  });

  it('I-06: 菜单打开后选区塌陷 → 菜单关闭且不执行动作', async () => {
    const { view } = setup();
    openMenuAtSelection(view);
    expect(screen.getByRole('menu')).toBeInTheDocument();

    act(() => {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, SELECTION_FROM)));
    });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(view.state.doc.textBetween(0, view.state.doc.content.size)).toBe(TEXT);
  });

  it('I-07: 只读上下文 → 写类项 aria-disabled，点击不产生事务', () => {
    const { view } = setup(true);
    openMenuAtSelection(view);
    const bold = screen.getByRole('menuitem', { name: /加粗/ });
    expect(bold).toHaveAttribute('aria-disabled', 'true');

    const before = view.state.doc;
    fireEvent.click(bold);
    expect(view.state.doc.eq(before)).toBe(true);
    expect(view.state.doc.rangeHasMark(SELECTION_FROM, SELECTION_TO, schema.marks.strong!)).toBe(false);
  });

  it('I-08: 点击菜单内按钮不冒泡到编辑器，也不触发编辑器失焦保存逻辑', () => {
    const { view } = setup();
    const onEditorClick = vi.fn();
    const onEditorBlur = vi.fn();
    view.dom.addEventListener('click', onEditorClick);
    view.dom.addEventListener('blur', onEditorBlur);

    openMenuAtSelection(view);
    fireEvent.click(document.querySelector('[data-menu-item="edit.copy"]') as HTMLElement);

    expect(onEditorClick).not.toHaveBeenCalled();
    expect(onEditorBlur).not.toHaveBeenCalled();
  });
});
