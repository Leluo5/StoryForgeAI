import { describe, expect, it, vi } from 'vitest';
import type { EditorView } from 'prosemirror-view';
import {
  buildEditorPaletteItems,
  syncEditorBridge,
  type EditorBridgeState,
} from './command-bridge';
import { createCommandRegistry } from './commands/registry';
import type { EditorCommand, EditorCommandContext, SelectionSnapshot } from './types';
import type { EditorMenuHostDeps } from './context-menu/context-menu-host';

// 真源：M3c-12 02-技术方案 §三 §六.3；T03 验收（registry 复用、可用性、参数子项、Markdown 整组隐藏）。

function makeDeps(overrides: Partial<EditorMenuHostDeps> = {}): EditorMenuHostDeps {
  return {
    workId: 'w1',
    chapterId: 'c1',
    readonly: false,
    saveState: 'saved',
    getBaseVersion: () => 3,
    openCommentComposer: vi.fn(),
    showToast: vi.fn(),
    ...overrides,
  };
}

function makeView(text = '选区文本'): EditorView {
  const snapshot: SelectionSnapshot = { from: 2, to: 6, text, baseVersion: 3 };
  return {
    state: {
      selection: { from: snapshot.from, to: snapshot.to },
      doc: {
        textBetween: () => text,
        content: { size: 100 },
      },
    },
    focus: vi.fn(),
    coordsAtPos: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    dispatch: vi.fn(),
  } as unknown as EditorView;
}

function makeBridge(overrides: Partial<EditorMenuHostDeps> = {}, view = makeView()): EditorBridgeState {
  return { view, deps: makeDeps(overrides) };
}

function makeStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & { data: Record<string, string> } {
  const data: Record<string, string> = {};
  return {
    data,
    getItem: (key) => data[key] ?? null,
    setItem: (key, value) => { data[key] = value; },
    removeItem: (key) => { delete data[key]; },
  };
}

describe('syncEditorBridge（M3c-12 T03）', () => {
  it('富文本且 view 就绪时注册，Markdown / 无 view 时置空', () => {
    const ref: { current: EditorBridgeState | null } = { current: null };
    const view = makeView();
    const deps = makeDeps();

    syncEditorBridge(ref, 'rich', view, deps);
    expect(ref.current?.view).toBe(view);

    syncEditorBridge(ref, 'markdown', view, deps);
    expect(ref.current).toBeNull();

    syncEditorBridge(ref, 'rich', null, deps);
    expect(ref.current).toBeNull();
  });
});

describe('buildEditorPaletteItems（M3c-12 T03）', () => {
  it('无桥接（Markdown / 未挂载）时整组隐藏', () => {
    expect(buildEditorPaletteItems(null)).toEqual([]);
  });

  it('与右键同 id：三入口共用 registry，命令 id 一致（D12）', () => {
    const items = buildEditorPaletteItems(makeBridge({
      capabilities: { knowledge: false, recommend: false, roleMarks: false, aiMenu: true },
    }));
    const ids = items.map((item) => item.itemId);
    expect(ids).toContain('comment.add');
    expect(ids).toContain('todo.add');
    expect(ids).toContain('ai.polish');
    expect(ids).toContain('edit.cut');
    expect(ids).toContain('export.copyMarkdown');
    // 无剧情树时剧情命令不渲染（C7）
    expect(ids).not.toContain('plot.anchor');
  });

  it('AI 组开关关闭时整组隐藏', () => {
    const items = buildEditorPaletteItems(makeBridge({ capabilities: undefined }));
    expect(items.some((item) => item.itemId.startsWith('ai.'))).toBe(false);
  });

  it('AI 组开关打开且选区足够长时出现 AI 命令与参数子项', () => {
    const items = buildEditorPaletteItems(makeBridge({
      capabilities: { knowledge: false, recommend: false, roleMarks: false, aiMenu: true },
    }));
    const polish = items.find((item) => item.itemId === 'ai.polish');
    expect(polish?.commandId).toBe('ai.polish');
    expect(polish?.group).toBe('editor');
    const child = items.find((item) => item.itemId === 'ai.polish:tone:literary');
    expect(child?.parentId).toBe('ai.polish');
    expect(child?.param).toEqual({ tone: 'literary' });
    expect(child?.label).toContain('更文学');
  });

  it('只读时禁用并给出原因（可用性原样透传）', () => {
    const items = buildEditorPaletteItems(makeBridge({ readonly: true }));
    const comment = items.find((item) => item.itemId === 'comment.add');
    expect(comment?.availability).toEqual({ available: false, reason: '当前标签只读' });
  });

  it('冲突态禁用并给出原因', () => {
    const items = buildEditorPaletteItems(makeBridge({ saveState: 'conflict' }));
    const todo = items.find((item) => item.itemId === 'todo.add');
    expect(todo?.availability.available).toBe(false);
    expect(todo?.availability.reason).toBe('先解决冲突');
  });

  it('参数子项执行前写回记忆，并以记忆后的参数执行父命令（§3.13）', () => {
    const run = vi.fn((_ctx: EditorCommandContext) => true);
    const command: EditorCommand = {
      id: 'ai.polish',
      label: '润色…',
      group: 'ai',
      run,
      paramOptions: [{ key: 'tone:literary', label: '更文学', param: { tone: 'literary' } }],
    };
    const storage = makeStorage();
    const items = buildEditorPaletteItems(
      makeBridge(),
      storage,
      createCommandRegistry([command])
    );
    const child = items.find((item) => item.itemId === 'ai.polish:tone:literary');
    expect(child).toBeDefined();
    child?.run();
    expect(storage.data['editor.cmdParams.ai.polish']).toBe(JSON.stringify({ tone: 'literary' }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[0]).toMatchObject({ params: { 'ai.polish': { tone: 'literary' } } });
  });
});
