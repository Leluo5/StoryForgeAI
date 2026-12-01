import type { CommentAnchor } from '@storyforge/contracts';
import { parseDocument, schema } from '@storyforge/editor-schema';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClipboardLike, EditorCommandContext, EditorCommandHost, SelectionSnapshot } from '../types';
import {
  annotateAvailability,
  captureAnchor,
  captureCoords,
  createAnnotateCommands,
  runTodoAdd,
  todoTitle,
  type AnnotateCommandDeps,
} from './annotate';

// ───────────────────────────── 测试基座 ─────────────────────────────

function makeView(text: string): EditorView {
  const doc = parseDocument({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
  const state = EditorState.create({ schema, doc });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const view = new EditorView(host, { state });
  // 初始光标放在文本内（避免默认 atStart 指向 doc 报 "not pointing into inline content" 警告）
  const initPos = Math.min(1, view.state.doc.content.size);
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, initPos, initPos)));
  Object.defineProperty(view, 'coordsAtPos', {
    value: vi.fn(() => ({ top: 100, bottom: 110, left: 200, right: 300 })),
    configurable: true,
  });
  return view;
}

const views: EditorView[] = [];
function track(view: EditorView): EditorView {
  views.push(view);
  return view;
}

afterEach(() => {
  views.splice(0).forEach((view) => view.destroy());
  document.body.innerHTML = '';
});

// ───────────────────────────── 可用性（DoD D03 + §3.5 禁用矩阵） ─────────────────────────────

function ctxBase(overrides: Partial<EditorCommandContext> = {}): EditorCommandContext {
  return {
    snapshot: { from: 2, to: 12, text: '被选中的文字', baseVersion: 3 },
    readonly: false,
    saveState: 'saved',
    aiTaskRunning: false,
    capabilities: { knowledge: true, recommend: true, roleMarks: true, aiMenu: false },
    params: {},
    ...overrides,
  };
}

describe('annotateAvailability（§3.5 禁用矩阵：只读 / 冲突与恢复中）', () => {
  it('可执行：非只读且保存态正常', () => {
    expect(annotateAvailability(ctxBase())).toEqual({ available: true });
  });

  it('优先级 1：只读禁用并给出原因「当前标签只读」', () => {
    expect(annotateAvailability(ctxBase({ readonly: true }))).toEqual({ available: false, reason: '当前标签只读' });
  });

  it('优先级 2：saveState=conflict 禁用「先解决冲突」', () => {
    expect(annotateAvailability(ctxBase({ saveState: 'conflict' }))).toEqual({ available: false, reason: '先解决冲突' });
    expect(annotateAvailability(ctxBase({ saveState: 'recovering' }))).toEqual({ available: false, reason: '先解决冲突' });
  });

  it('保存态 saved / saving 可执行（不误禁）', () => {
    expect(annotateAvailability(ctxBase({ saveState: 'saved' })).available).toBe(true);
    expect(annotateAvailability(ctxBase({ saveState: 'saving' })).available).toBe(true);
  });
});

// ───────────────────────────── 锚点采集（§3.2 锚点策略 + §3.7） ─────────────────────────────

describe('captureAnchor（§3.7 添加评论：锚定快照与 baseVersion）', () => {
  it('有选区：start=from、end=to、original_text=选区原文、version=baseVersion（C8 快照一致）', () => {
    const view = track(makeView('一二三四五六七八九十'));
    // ProseMirror text 节点从 position 1 开始：position 3..7 对应文本索引 2..6（'三四五六'）
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3, 7)));
    const { from, to } = view.state.selection;
    const snapshot: SelectionSnapshot = { from, to, text: '三四五六', baseVersion: 7 };
    const anchor = captureAnchor(view, snapshot);
    expect(anchor.start).toBe(3);
    expect(anchor.end).toBe(7);
    expect(anchor.original_text).toBe('三四五六');
    expect(anchor.version).toBe(7);
    // textBetween(0, 3) = 前两个字符 '一二'；textBetween(7, 11) = '七八九十'
    expect(anchor.before_text).toBe('一二');
    expect(anchor.after_text).toBe('七八九十');
  });

  it('无选区（空锚点策略 §3.2）：取光标位置，end=start+1 且 end>start', () => {
    const view = track(makeView('abcdef'));
    // 光标塌陷：from=to=3
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, 3, 3)));
    const snapshot: SelectionSnapshot = { from: 3, to: 3, text: '', baseVersion: 2 };
    const anchor = captureAnchor(view, snapshot);
    expect(anchor.start).toBe(3);
    expect(anchor.end).toBe(4);
    expect(anchor.original_text).toBe('');
    expect(anchor.version).toBe(2);
  });

  it('无选区光标在文末：end 仍大于 start（不越界）', () => {
    const view = track(makeView('abc'));
    const docSize = view.state.doc.content.size;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, docSize, docSize)));
    const snapshot: SelectionSnapshot = { from: docSize, to: docSize, text: '', baseVersion: 1 };
    const anchor = captureAnchor(view, snapshot);
    expect(anchor.end).toBeGreaterThan(anchor.start);
  });
});

describe('captureCoords（§3.2-1：有选区取选区末端，无选区取光标）', () => {
  it('返回 view.coordsAtPos 的坐标', () => {
    const view = track(makeView('hello'));
    const coords = captureCoords(view);
    expect(coords).toEqual({ top: 100, bottom: 110, left: 200, right: 300 });
  });
});

describe('todoTitle（§3.7 添加待办：标题=选区截断 40 字）', () => {
  it('选区文本截断为 40 字', () => {
    const long = '字'.repeat(80);
    expect(todoTitle({ from: 0, to: 80, text: long, baseVersion: 1 })).toBe('字'.repeat(40));
  });

  it('短选区原样返回', () => {
    expect(todoTitle({ from: 0, to: 5, text: '短文本', baseVersion: 1 })).toBe('短文本');
  });

  it('空选区返回空串（由调用方兜底提示）', () => {
    expect(todoTitle({ from: 0, to: 0, text: '', baseVersion: 1 })).toBe('');
  });
});

// ───────────────────────────── 命令对象 ─────────────────────────────

function makeHost(overrides: Partial<EditorCommandHost> = {}): EditorCommandHost & {
  showToastMock: ReturnType<typeof vi.fn>;
  openCommentComposerMock: ReturnType<typeof vi.fn>;
} {
  const showToastMock = vi.fn();
  const openCommentComposerMock = vi.fn();
  const clipboard: ClipboardLike = { writeText: vi.fn(async () => undefined), readText: vi.fn(async () => '') };
  const base: EditorCommandHost = {
    view: track(makeView('被选中文字内容')),
    workId: 'work-1',
    chapterId: 'chapter-1',
    openCommentComposer: openCommentComposerMock,
    showToast: showToastMock,
    clipboard,
    ...overrides,
  } as EditorCommandHost;
  return { ...base, showToastMock, openCommentComposerMock };
}

function makeDeps(createTodoImpl: AnnotateCommandDeps['createTodo'] = vi.fn(async () => ({ todo: {} as never }))): AnnotateCommandDeps {
  return { createTodo: createTodoImpl };
}

describe('comment.add 命令（§3.7 添加评论）', () => {
  it('菜单关闭语义：执行后打开评论输入浮层，锚定快照与 baseVersion', () => {
    const host = makeHost();
    const commentAdd = createAnnotateCommands(makeDeps())[0]!;
    const ctx = ctxBase({ host });
    const result = commentAdd.run(ctx);
    expect(result).toBe(true);
    expect(host.openCommentComposerMock).toHaveBeenCalledTimes(1);
    const payload = host.openCommentComposerMock.mock.calls[0]![0];
    expect(payload.snapshot).toEqual(ctx.snapshot);
    expect(payload.anchor.version).toBe(ctx.snapshot.baseVersion);
    expect(payload.coords).toEqual({ top: 100, bottom: 110, left: 200, right: 300 });
  });

  it('选区高亮保留：浮层打开时快照锚点来自菜单打开瞬间（C8 快照一致）', () => {
    const host = makeHost();
    const commentAdd = createAnnotateCommands(makeDeps())[0]!;
    const snapshot: SelectionSnapshot = { from: 2, to: 6, text: '被选', baseVersion: 5 };
    const ctx = ctxBase({ host, snapshot });
    commentAdd.run(ctx);
    const payload = host.openCommentComposerMock.mock.calls[0]![0] as { anchor: CommentAnchor };
    expect(payload.anchor).toMatchObject({ start: 2, end: 6, version: 5 });
  });
});

describe('todo.add 命令（§3.7 添加待办）', () => {
  it('成功：调 createTodo（workId + title=选区截断）+ Toast「已添加待办」可撤销 3s', async () => {
    const createTodoMock = vi.fn(async () => ({ todo: {} as never }));
    const host = makeHost();
    const todoAdd = createAnnotateCommands(makeDeps(createTodoMock))[1]!;
    const snapshot: SelectionSnapshot = { from: 2, to: 12, text: '要转成待办的文字'.repeat(10), baseVersion: 1 };
    const result = await todoAdd.run(ctxBase({ host, snapshot }));
    expect(result).toBe(true);
    expect(createTodoMock).toHaveBeenCalledWith('work-1', {
      title: '要转成待办的文字'.repeat(10).slice(0, 40),
      chapter_id: 'chapter-1',
    });
    expect(host.showToastMock).toHaveBeenCalledWith('已添加待办', { durationMs: 3000 });
  });

  it('失败：Toast 错误 + 重试回调（onUndo），不自动关闭（durationMs: 0）', async () => {
    const createTodoMock = vi.fn(async () => { throw new Error('网络异常'); });
    const host = makeHost();
    const todoAdd = createAnnotateCommands(makeDeps(createTodoMock))[1]!;
    const result = await todoAdd.run(ctxBase({ host }));
    expect(result).toBe(true);
    expect(host.showToastMock).toHaveBeenCalledWith('网络异常', expect.objectContaining({ durationMs: 0 }));
    const options = host.showToastMock.mock.calls[0]![1] as { onUndo?: () => void };
    expect(typeof options.onUndo).toBe('function');
    // 重试仍失败：不抛出异常（保持 Toast 重试语义，用户可继续重试）
    expect(() => options.onUndo?.()).not.toThrow();
  });

  it('空选区：提示先选择文字，不调后端', async () => {
    const createTodoMock = vi.fn(async () => ({ todo: {} as never }));
    const host = makeHost();
    const todoAdd = createAnnotateCommands(makeDeps(createTodoMock))[1]!;
    const result = await todoAdd.run(ctxBase({ host, snapshot: { from: 3, to: 3, text: '', baseVersion: 1 } }));
    expect(result).toBe(true);
    expect(createTodoMock).not.toHaveBeenCalled();
    expect(host.showToastMock).toHaveBeenCalledWith('请先选择文字再添加待办', { durationMs: 0 });
  });

  it('host 未注入：不静默降级（仍消费，避免菜单报错）', async () => {
    const createTodoMock = vi.fn(async () => ({ todo: {} as never }));
    const todoAdd = createAnnotateCommands(makeDeps(createTodoMock))[1]!;
    const result = await todoAdd.run(ctxBase()); // 无 host
    expect(result).toBe(true);
    expect(createTodoMock).not.toHaveBeenCalled();
  });
});

describe('runTodoAdd（失败重试复用同一执行体）', () => {
  it('失败后 onUndo 重试再次调用 createTodo', async () => {
    let calls = 0;
    const createTodoMock = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error('首次失败');
      return { todo: {} as never };
    });
    const host = makeHost();
    const ctx = ctxBase({ host });
    await runTodoAdd(ctx, makeDeps(createTodoMock));
    expect(host.showToastMock).toHaveBeenCalledWith('首次失败', expect.objectContaining({ durationMs: 0 }));
    const options = host.showToastMock.mock.calls[0]![1] as { onUndo?: () => void };
    options.onUndo?.();
    await Promise.resolve();
    expect(createTodoMock).toHaveBeenCalledTimes(2);
    expect(host.showToastMock).toHaveBeenLastCalledWith('已添加待办', { durationMs: 3000 });
  });
});
