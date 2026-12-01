import { parseDocument, schema } from '@storyforge/editor-schema';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ClipboardLike, EditorCommandContext, EditorCommandHost, SelectionSnapshot } from '../types';
import { createExportCommands, exportAvailability, selectionToMarkdown } from './export';

// ───────────────────────────── 测试基座 ─────────────────────────────

/** 构造带真实标记的文档（含加粗 / 斜体），用于验证 Markdown 序列化保留语义 */
function makeRichDoc(): EditorView {
  const doc = parseDocument({
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '前缀' },
          { type: 'text', marks: [{ type: 'strong' }], text: '加粗词' },
          { type: 'text', marks: [{ type: 'em' }], text: '斜体词' },
          { type: 'text', text: '后缀' },
        ],
      },
      { type: 'paragraph', content: [{ type: 'text', text: '第二段' }] },
    ],
  });
  const state = EditorState.create({ schema, doc });
  const host = document.createElement('div');
  document.body.appendChild(host);
  return new EditorView(host, { state });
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

/** 宿主：断言用的 writeTextMock 与 host.clipboard 内实现为同一实例 */
function makeHost(
  view: EditorView,
  impl?: Partial<ClipboardLike>
): EditorCommandHost & {
  showToastMock: ReturnType<typeof vi.fn>;
  clipboard: ClipboardLike;
  writeTextMock: ReturnType<typeof vi.fn>;
} {
  const writeTextMock = vi.fn(async () => undefined);
  const clipboard: ClipboardLike = { writeText: writeTextMock, readText: vi.fn(async () => ''), ...impl };
  const showToastMock = vi.fn();
  return {
    view: track(view),
    workId: 'work-1',
    chapterId: 'chapter-1',
    openCommentComposer: vi.fn(),
    showToast: showToastMock,
    clipboard,
    writeTextMock,
    showToastMock,
  };
}

/** 快照：覆盖文档首段全部文字（含标记），保留加粗 / 斜体语义 */
function richSnapshot(): SelectionSnapshot {
  return { from: 1, to: 12, text: '前缀加粗词斜体词后缀', baseVersion: 5 };
}

function ctxBase(overrides: Partial<EditorCommandContext> = {}): EditorCommandContext {
  return {
    snapshot: richSnapshot(),
    readonly: false,
    saveState: 'saved',
    aiTaskRunning: false,
    capabilities: { knowledge: true, recommend: true, roleMarks: true, aiMenu: false },
    params: {},
    ...overrides,
  };
}

// ───────────────────────────── 可用性（§3.6 无选区不渲染 + D03 只读） ─────────────────────────────

describe('exportAvailability', () => {
  it('有选区可执行', () => {
    expect(exportAvailability(ctxBase())).toEqual({ available: true });
  });

  it('无选区 hidden=true（C7 隐藏优于禁用）', () => {
    expect(exportAvailability(ctxBase({ snapshot: { from: 4, to: 4, text: '', baseVersion: 2 } }))).toEqual({
      available: false,
      hidden: true,
    });
  });

  it('只读禁用', () => {
    expect(exportAvailability(ctxBase({ readonly: true }))).toEqual({
      available: false,
      reason: '当前标签只读',
    });
  });

  it('conflict 禁用', () => {
    expect(exportAvailability(ctxBase({ saveState: 'conflict' }))).toEqual({
      available: false,
      reason: '先解决冲突',
    });
  });
});

// ───────────────────────────── selectionToMarkdown（§3.7 editor-schema 序列化） ─────────────────────────────

describe('selectionToMarkdown', () => {
  it('有选区：序列化保留加粗/斜体标记', () => {
    const view = track(makeRichDoc());
    const markdown = selectionToMarkdown(view, richSnapshot());
    expect(markdown).not.toBeNull();
    expect(markdown).toContain('**加粗词**');
    expect(markdown).toContain('*斜体词*');
    expect(markdown).toContain('前缀');
    expect(markdown).toContain('后缀');
  });

  it('无选区返回 null', () => {
    const view = track(makeRichDoc());
    expect(selectionToMarkdown(view, { from: 5, to: 5, text: '', baseVersion: 1 })).toBeNull();
  });

  it('越界坐标被钳制到文档范围（不抛错）', () => {
    const view = track(makeRichDoc());
    const size = view.state.doc.content.size;
    expect(selectionToMarkdown(view, { from: size + 100, to: size + 200, text: '', baseVersion: 1 })).toBeNull();
    expect(selectionToMarkdown(view, { from: -5, to: -3, text: '', baseVersion: 1 })).toBeNull();
  });
});

// ───────────────────────────── export.copyMarkdown 命令 ─────────────────────────────

describe('export.copyMarkdown（§3.7 复制 Markdown）', () => {
  it('成功：写入 Markdown 并 Toast「已复制 Markdown」', async () => {
    const host = makeHost(track(makeRichDoc()));
    const [cmd] = createExportCommands();
    const result = await cmd!.run(ctxBase({ host }));
    expect(result).toBe(true);
    expect(host.writeTextMock).toHaveBeenCalledTimes(1);
    const written = host.writeTextMock.mock.calls[0]![0] as string;
    expect(written).toContain('**加粗词**');
    expect(host.showToastMock).toHaveBeenCalledWith('已复制 Markdown', { durationMs: 3000 });
  });

  it('空范围回退：selectionToMarkdown 返回 null → 写入选区快照纯文本', async () => {
    const host = makeHost(track(makeRichDoc()));
    const [cmd] = createExportCommands();
    const result = await cmd!.run(
      ctxBase({ host, snapshot: { from: 3, to: 3, text: '纯文本回退', baseVersion: 1 } })
    );
    expect(result).toBe(true);
    expect(host.writeTextMock).toHaveBeenCalledWith('纯文本回退');
    expect(host.showToastMock).toHaveBeenCalledWith('已复制 Markdown', { durationMs: 3000 });
  });

  it('跨段落选区：混合格式序列化（不抛错）', async () => {
    const host = makeHost(track(makeRichDoc()));
    const [cmd] = createExportCommands();
    // 跨首段与第二段（片段为「内联 + 块级」混合）
    const result = await cmd!.run(
      ctxBase({ host, snapshot: { from: 1, to: 16, text: '前缀加粗词斜体词后缀第二段', baseVersion: 5 } })
    );
    expect(result).toBe(true);
    expect(host.writeTextMock).toHaveBeenCalledTimes(1);
    const written = host.writeTextMock.mock.calls[0]![0] as string;
    expect(written).toContain('**加粗词**');
    expect(written).toContain('第二段');
  });

  it('剪贴板失败：Toast 提示且不抛错', async () => {
    const host = makeHost(track(makeRichDoc()), {
      writeText: vi.fn(async () => {
        throw new Error('剪贴板被拒绝');
      }),
    });
    const [cmd] = createExportCommands();
    const result = await cmd!.run(ctxBase({ host }));
    expect(result).toBe(true);
    expect(host.showToastMock).toHaveBeenCalledWith('剪贴板被拒绝', { durationMs: 0 });
  });

  it('host 未注入：消费但不报错', async () => {
    const [cmd] = createExportCommands();
    expect(await cmd!.run(ctxBase())).toBe(true);
  });
});