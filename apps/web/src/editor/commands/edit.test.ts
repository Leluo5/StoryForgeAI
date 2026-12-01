import { parseDocument, schema } from '@storyforge/editor-schema';
import { TextSelection, EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClipboardLike, EditorCommandContext, EditorCommandHost, SelectionSnapshot } from '../types';
import {
  chunkInsertText,
  clampRange,
  createEditCommands,
  editAvailability,
  schemaSupportsMark,
  PASTE_CHUNK_SIZE,
} from './edit';

// ───────────────────────────── 测试基座 ─────────────────────────────

function makeView(text: string): EditorView {
  const doc = parseDocument({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
  const state = EditorState.create({ schema, doc });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const view = new EditorView(host, { state });
  const initPos = Math.min(1, view.state.doc.content.size);
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, initPos, initPos)));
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
  vi.useRealTimers();
});

/**
 * 构造命令宿主。`impl` 提供剪贴板行为覆盖；返回对象同时暴露 mock 引用，
 * 保证断言对象与 host.clipboard 内的实现是同一实例。
 */
function makeHost(
  text = '被选中的文字内容',
  impl?: Partial<ClipboardLike>,
  onPasteProgress?: (done: number, total: number) => void
): EditorCommandHost & {
  showToastMock: ReturnType<typeof vi.fn>;
  clipboard: ClipboardLike;
  writeTextMock: ReturnType<typeof vi.fn>;
  readTextMock: ReturnType<typeof vi.fn>;
  onPasteProgress?: (done: number, total: number) => void;
} {
  const writeTextMock = vi.fn(async () => undefined);
  const readTextMock = vi.fn(async () => '');
  const clipboard: ClipboardLike = { writeText: writeTextMock, readText: readTextMock, ...impl };
  const showToastMock = vi.fn();
  return {
    view: track(makeView(text)),
    workId: 'work-1',
    chapterId: 'chapter-1',
    openCommentComposer: vi.fn(),
    showToast: showToastMock,
    clipboard,
    writeTextMock,
    readTextMock,
    ...(onPasteProgress ? { onPasteProgress } : {}),
    showToastMock,
  };
}

/** 快照：覆盖文档首段全部文字（from=1，长度=文字数） */
function ctxBase(overrides: Partial<EditorCommandContext> = {}): EditorCommandContext {
  return {
    snapshot: { from: 1, to: 11, text: '被选中的文字内容', baseVersion: 3 },
    readonly: false,
    saveState: 'saved',
    aiTaskRunning: false,
    capabilities: { knowledge: true, recommend: true, roleMarks: true, aiMenu: false },
    params: {},
    ...overrides,
  };
}

// ───────────────────────────── 可用性（DoD D03 + §3.5 禁用矩阵） ─────────────────────────────

describe('editAvailability（§3.5 禁用矩阵）', () => {
  it('可执行：非只读且保存态正常', () => {
    expect(editAvailability(ctxBase())).toEqual({ available: true });
  });

  it('优先级 1：只读禁用「当前标签只读」', () => {
    expect(editAvailability(ctxBase({ readonly: true }))).toEqual({ available: false, reason: '当前标签只读' });
  });

  it('优先级 2：conflict / recovering 禁用「先解决冲突」', () => {
    expect(editAvailability(ctxBase({ saveState: 'conflict' }))).toEqual({
      available: false,
      reason: '先解决冲突',
    });
    expect(editAvailability(ctxBase({ saveState: 'recovering' }))).toEqual({
      available: false,
      reason: '先解决冲突',
    });
  });

  it('saved / saving 不误禁', () => {
    expect(editAvailability(ctxBase({ saveState: 'saved' })).available).toBe(true);
    expect(editAvailability(ctxBase({ saveState: 'saving' })).available).toBe(true);
  });
});

describe('schemaSupportsMark（§3.7 Schema 不允许时禁用）', () => {
  it('基础 schema 支持 strong 与 em', () => {
    expect(schemaSupportsMark('strong')).toBe(true);
    expect(schemaSupportsMark('em')).toBe(true);
  });
});

describe('clampRange（快照越界钳制，避免越界事务）', () => {
  it('范围在文档内：原样返回', () => {
    expect(clampRange(2, 10, 100)).toEqual({ from: 2, to: 10 });
  });

  it('负坐标钳制到 0；超界钳制到文档大小', () => {
    expect(clampRange(-5, -3, 100)).toEqual({ from: 0, to: 0 });
    expect(clampRange(200, 500, 100)).toEqual({ from: 100, to: 100 });
  });
});

// ───────────────────────────── 分片切分（§3.7 超大粘贴不阻塞输入） ─────────────────────────────

describe('chunkInsertText（§3.7 分片事务）', () => {
  it('空文本返回空数组', () => {
    expect(chunkInsertText('')).toEqual([]);
  });

  it('短文本单片', () => {
    expect(chunkInsertText('短文本', PASTE_CHUNK_SIZE)).toEqual(['短文本']);
  });

  it('优先在换行处断开（不在行中间切断）', () => {
    const text = 'a\n'.repeat(600); // 600 行，长 1200
    const chunks = chunkInsertText(text, 1000);
    expect(chunks.join('')).toBe(text);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(1000);
      if (chunk !== chunks[chunks.length - 1]) expect(chunk.endsWith('\n')).toBe(true);
    }
  });

  it('超长无换行段按 chunkSize 硬切', () => {
    const text = 'x'.repeat(2500);
    const chunks = chunkInsertText(text, 1000);
    expect(chunks).toEqual(['x'.repeat(1000), 'x'.repeat(1000), 'x'.repeat(500)]);
    expect(chunks.join('')).toBe(text);
  });
});

// ───────────────────────────── 编辑组命令 ─────────────────────────────

describe('edit.cut / edit.copy（§3.7 剪切/复制：原生剪贴板，无 Toast）', () => {
  it('复制：写入选区原文到剪贴板，不改动文档', async () => {
    const host = makeHost();
    const [, copy] = createEditCommands();
    const result = await copy!.run(ctxBase({ host }));
    expect(result).toBe(true);
    expect(host.writeTextMock).toHaveBeenCalledWith('被选中的文字内容');
    expect(host.showToastMock).not.toHaveBeenCalled();
    expect(host.view.state.doc.content.size).toBeGreaterThan(0);
  });

  it('剪切：写入剪贴板后移除选区（文档变小）', async () => {
    const host = makeHost();
    const [cut] = createEditCommands();
    const sizeBefore = host.view.state.doc.content.size;
    await cut!.run(ctxBase({ host }));
    expect(host.writeTextMock).toHaveBeenCalledWith('被选中的文字内容');
    expect(host.view.state.doc.content.size).toBeLessThan(sizeBefore);
  });

  it('复制失败：Toast 提示且不抛错', async () => {
    const host = makeHost('被选中的文字内容', {
      writeText: vi.fn(async () => {
        throw new Error('剪贴板不可用');
      }),
    });
    const [, copy] = createEditCommands();
    const result = await copy!.run(ctxBase({ host }));
    expect(result).toBe(true);
    expect(host.showToastMock).toHaveBeenCalledWith('剪贴板不可用', { durationMs: 0 });
  });

  it('host 未注入：消费但不报错（不静默降级）', async () => {
    const [, copy] = createEditCommands();
    expect(await copy!.run(ctxBase())).toBe(true);
  });
});

describe('edit.paste（§3.7 在快照位置粘贴，分片事务）', () => {
  it('单片粘贴：替换选区内容并回报进度', async () => {
    const onProgress = vi.fn();
    const host = makeHost('原有正文', { readText: async () => '粘贴的文本' }, onProgress);
    const [,, paste] = createEditCommands();
    await paste!.run(ctxBase({ host }));
    expect(host.view.state.doc.textBetween(0, host.view.state.doc.content.size)).toBe('粘贴的文本');
    expect(onProgress).toHaveBeenCalledWith(1, 1);
  });

  it('超大粘贴分片：逐片推进光标，总内容完整', async () => {
    const pasted = '片'.repeat(2500);
    const onProgress = vi.fn();
    const host = makeHost('原有正文', { readText: async () => pasted }, onProgress);
    const [,, paste] = createEditCommands();
    await paste!.run(ctxBase({ host }));
    expect(onProgress.mock.calls.length).toBe(3);
    expect(onProgress).toHaveBeenLastCalledWith(3, 3);
    expect(host.view.state.doc.textBetween(0, host.view.state.doc.content.size)).toContain(pasted);
  });

  it('空剪贴板：不做任何事务', async () => {
    const onProgress = vi.fn();
    const host = makeHost('原有正文', { readText: async () => '' }, onProgress);
    const [,, paste] = createEditCommands();
    const sizeBefore = host.view.state.doc.content.size;
    await paste!.run(ctxBase({ host }));
    expect(host.view.state.doc.content.size).toBe(sizeBefore);
    expect(onProgress).not.toHaveBeenCalled();
  });

  it('读取剪贴板失败：Toast 提示', async () => {
    const host = makeHost('原有正文', {
      readText: vi.fn(async () => {
        throw new Error('读取剪贴板失败');
      }),
    });
    const [,, paste] = createEditCommands();
    await paste!.run(ctxBase({ host }));
    expect(host.showToastMock).toHaveBeenCalledWith('读取剪贴板失败', { durationMs: 0 });
  });
});

describe('edit.bold / edit.italic / edit.clearFormat（§3.7 对快照范围应用事务）', () => {
  it('加粗：快照范围获得 strong 标记', async () => {
    const host = makeHost();
    const [,,, bold] = createEditCommands();
    expect(bold!.run(ctxBase({ host }))).toBe(true);
    expect(host.view.state.doc.rangeHasMark(1, 10, schema.mark('strong'))).toBe(true);
  });

  it('斜体：快照范围获得 em 标记', () => {
    const host = makeHost();
    const [,,,, italic] = createEditCommands();
    italic!.run(ctxBase({ host }));
    expect(host.view.state.doc.rangeHasMark(1, 10, schema.mark('em'))).toBe(true);
  });

  it('清除格式：同范围 removeMark 去掉全部标记', () => {
    const host = makeHost();
    const commands = createEditCommands();
    commands[3]!.run(ctxBase({ host })); // 加粗
    commands[4]!.run(ctxBase({ host })); // 斜体
    expect(host.view.state.doc.rangeHasMark(1, 10, schema.mark('strong'))).toBe(true);
    commands[5]!.run(ctxBase({ host })); // 清除格式
    expect(host.view.state.doc.rangeHasMark(1, 10, schema.mark('strong'))).toBe(false);
    expect(host.view.state.doc.rangeHasMark(1, 10, schema.mark('em'))).toBe(false);
  });

  it('快照越界：不越界 dispatch（钳制后安全）', () => {
    const host = makeHost();
    const [,,, bold] = createEditCommands();
    const snapshot: SelectionSnapshot = { from: 500, to: 900, text: '', baseVersion: 3 };
    expect(bold!.run(ctxBase({ host, snapshot }))).toBe(true);
  });

  it('只读：加粗禁用（when 给出原因）', () => {
    const [,,, bold] = createEditCommands();
    expect(bold!.when!(ctxBase({ readonly: true }))).toEqual({
      available: false,
      reason: '当前标签只读',
    });
  });
});