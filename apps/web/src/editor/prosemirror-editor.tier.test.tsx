import { createRef } from 'react';
import { render, waitFor } from '@testing-library/react';
import type { ProseMirrorNode } from '@storyforge/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProseMirrorEditor, type ProseMirrorEditorHandle } from './prosemirror-editor';
import type { Comment } from '@storyforge/contracts';
import type { DecorationMetrics } from './decorations/metrics';
import type { DecorationTier as Tier } from './decorations/tier';
import type { DecorationSet } from 'prosemirror-view';

// ───────────────────────────── T08 装饰降级 FSM 接线 ─────────────────────────────
// 断言：编辑器按 threshold/buildSample 驱动降级 FSM，经 onDecorationsTierChange 上报档位，
// 手动 setTier/restoreTier 经句柄转发，L3 性能模式关闭全部正文内联装饰。

const PID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const COMMENT_ID = 'comment-1';

const DOC: ProseMirrorNode = {
  type: 'doc',
  content: [
    { type: 'paragraph', attrs: { pid: PID_A }, content: [{ type: 'text', text: '第一段正文' }] },
    { type: 'paragraph', attrs: { pid: PID_B }, content: [{ type: 'text', text: '第二段正文' }] }
  ]
};

function commentFixture(): Comment {
  return {
    id: COMMENT_ID,
    status: 'open',
    author: { id: 'u1', display_name: '作者', avatar_url: '' },
    body: '评论正文',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    anchor_status: 'attached',
    anchor: { start: 7, end: 8 }
  } as unknown as Comment;
}

// rAF：T08 测试用 setTimeout(0) 异步调度帧回调，避免同步执行造成 startFpsSampler 的 rAF
// 循环栈溢出，同时让 ProseMirror 异步装饰渲染在宏任务边界落地（T07 focus 测试各自 stub，互不影响）。
let frameHandles: ReturnType<typeof setTimeout>[] = [];
beforeEach(() => {
  frameHandles = [];
  vi.stubGlobal('requestAnimationFrame', (cb: (time: number) => void) => {
    const handle = setTimeout(() => cb(0), 0);
    frameHandles.push(handle);
    return handle;
  });
  vi.stubGlobal('cancelAnimationFrame', (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle));
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  frameHandles.forEach((handle) => clearTimeout(handle));
  frameHandles = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function renderEditor(overrides: {
  roleMarks?: unknown[];
  commentAnchors?: Comment[];
  onDecorationsTierChange?: (tier: Tier) => void;
  onDecorationMetrics?: (metrics: DecorationMetrics) => void;
} = {}) {
  const ref = createRef<ProseMirrorEditorHandle>();
  const onDocument = vi.fn();
  const view = render(
    <ProseMirrorEditor
      ref={ref}
      initialDocument={DOC}
      readOnly={false}
      onDocument={onDocument}
      roleMarks={overrides.roleMarks as never}
      commentAnchors={overrides.commentAnchors}
      onDecorationsTierChange={overrides.onDecorationsTierChange}
      onDecorationMetrics={overrides.onDecorationMetrics}
    />
  );
  return { ...view, ref, onDocument };
}

describe('ProseMirrorEditor 装饰降级 FSM 接线（T08）', () => {
  it('句柄暴露 setTier/restoreTier，手动设档上报档位变化', () => {
    const onTierChange = vi.fn();
    const { ref } = renderEditor({ onDecorationsTierChange: onTierChange });
    const editor = ref.current!;
    expect(typeof editor.setTier).toBe('function');
    expect(typeof editor.restoreTier).toBe('function');

    // 手动设 L3：上报 L3（首次挂载已上报 L0，这里应追加 L3）。
    editor.setTier('L3');
    expect(onTierChange).toHaveBeenCalledWith('L3');

    // 手动恢复：上报 L0。
    editor.restoreTier();
    expect(onTierChange).toHaveBeenCalledWith('L0');
  });

  it('L3 性能模式关闭全部正文内联装饰（角色底纹/评论锚点均不渲染）', async () => {
    const { ref } = renderEditor({
      roleMarks: [
        { pid: PID_A, label: '已归档 A' },
        { pid: PID_B, label: '已归档 B' }
      ],
      commentAnchors: [commentFixture()]
    });
    const editor = ref.current!;
    const view = editor.getView()!;
    const decorationsOf = (): number => {
      const decorations = view.someProp('decorations');
      return decorations ? (decorations as (state: typeof view.state) => DecorationSet)(view.state).find().length : 0;
    };

    // 初始 L0：角色 widget 与评论锚点均渲染（装饰集合非空）。
    await waitFor(() => expect(decorationsOf()).toBeGreaterThan(0));

    // 手动切 L3：装饰层全部关闭（性能模式不渲染任何正文内联装饰）。
    editor.setTier('L3');
    await waitFor(() => expect(decorationsOf()).toBe(0));

    // 恢复 L0：装饰重新出现。
    editor.restoreTier();
    await waitFor(() => expect(decorationsOf()).toBeGreaterThan(0));
  });

  it('上报装饰构建指标（onDecorationMetrics 收到 buildMs/widgetCount/fps）', async () => {
    vi.useFakeTimers();
    const onMetrics = vi.fn();
    const { ref } = renderEditor({ onDecorationMetrics: onMetrics });
    const editor = ref.current!;

    // 初始挂载会构建一次装饰并上报指标（经 queueMicrotask 延后，需等待微任务落地）。
    editor.setTier('L0');
    await vi.advanceTimersByTimeAsync(0);
    expect(onMetrics).toHaveBeenCalled();
    const metrics = onMetrics.mock.calls[onMetrics.mock.calls.length - 1]![0] as DecorationMetrics;
    expect(typeof metrics.buildMs).toBe('number');
    expect(typeof metrics.widgetCount).toBe('number');
    expect(typeof metrics.fps).toBe('number');
  });

  it('长文阈值升档：docChars 超过阈值上报 L1（FSM threshold 驱动）', async () => {
    vi.useFakeTimers();
    const onTierChange = vi.fn();
    // 构造超长文档（>30000 字符）：生成多个段落，每段配合法 UUID pid。
    const longDoc: ProseMirrorNode = {
      type: 'doc',
      content: Array.from({ length: 1200 }, (_, index) => ({
        type: 'paragraph',
        attrs: { pid: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}` },
        content: [{ type: 'text', text: '这行是用于撑大文档长度的正文内容，用来触发长文降级阈值判定。' }]
      }))
    };
    const ref = createRef<ProseMirrorEditorHandle>();
    render(
      <ProseMirrorEditor
        ref={ref}
        initialDocument={longDoc}
        readOnly={false}
        onDocument={vi.fn()}
        onDecorationsTierChange={onTierChange}
      />
    );
    const editor = ref.current!;
    expect(editor).toBeTruthy();
    await vi.advanceTimersByTimeAsync(0);

    // 挂载后首帧上报 L0；长文 threshold 在首次构建即升 L1，onTierChange 应收到 L1。
    const calls = onTierChange.mock.calls.map((call) => call[0] as Tier);
    expect(calls).toContain('L1');
  });
});
