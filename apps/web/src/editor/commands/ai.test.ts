import { describe, it, expect, vi } from 'vitest';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { parseDocument, schema } from '@storyforge/editor-schema';
import { resetRuntimeFeatureSettings, setRuntimeFeatureSettings } from '../../settings/runtime';
import type { CommandParams, EditorCommandContext, EditorCommandHost } from '../types';
import {
  aiContinueAvailability,
  aiSelectionAvailability,
  collectContextWindows,
  expandLabel,
  runAiCommand,
} from './ai';

// ───────────────────────────── AI 组命令（T23） ─────────────────────────────
// 真源：M-Ed-2 接口与时序 §一 + 交互细则 §3.5/§3.13。断言只覆盖链路与约束，不猜生成内容。

const PARAGRAPHS = ['第一段前文', '目标选区文本', '第三段后文'] as const;

function createView(): { view: EditorView; range: { from: number; to: number } } {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const doc = parseDocument({
    type: 'doc',
    content: PARAGRAPHS.map((text) => ({
      type: 'paragraph',
      content: [{ type: 'text', text }],
    })),
  });
  const view = new EditorView(host, { state: EditorState.create({ schema, doc }) });
  const start = doc.child(0).nodeSize + 1;
  return { view, range: { from: start, to: start + PARAGRAPHS[1].length } };
}

function makeContext(
  view: EditorView,
  range: { from: number; to: number },
  options: {
    params?: Partial<Record<'ai.polish' | 'ai.expand' | 'ai.rewrite', CommandParams>>;
    startAiTask?: ReturnType<typeof vi.fn>;
    overrides?: Partial<EditorCommandContext>;
  } = {}
): { ctx: EditorCommandContext; startAiTask: ReturnType<typeof vi.fn>; showToast: ReturnType<typeof vi.fn>; view: EditorView } {
  const startAiTask = options.startAiTask ?? vi.fn().mockResolvedValue(true);
  const showToast = vi.fn();
  const host = {
    view,
    workId: 'work-1',
    chapterId: 'chapter-1',
    openCommentComposer: vi.fn(),
    showToast,
    clipboard: { writeText: async () => undefined, readText: async () => '' },
    startAiTask,
  } as unknown as EditorCommandHost;
  const ctx: EditorCommandContext = {
    snapshot: {
      from: range.from,
      to: range.to,
      text: PARAGRAPHS[1],
      baseVersion: 7,
    },
    readonly: false,
    saveState: 'saved',
    aiTaskRunning: false,
    capabilities: { knowledge: false, recommend: false, roleMarks: false, aiMenu: true },
    params: options.params ?? {},
    host,
    ...options.overrides,
  };
  return { ctx, startAiTask, showToast, view };
}

describe('AI 组可用性（§3.5 禁用矩阵）', () => {
  const snap = { from: 1, to: 5, text: '四个字', baseVersion: 1 };
  const base = {
    snapshot: snap,
    readonly: false,
    saveState: 'saved' as const,
    aiTaskRunning: false,
    capabilities: { knowledge: false, recommend: false, roleMarks: false, aiMenu: true },
    params: {},
  };

  it('editor.aiMenu 关闭时整组隐藏（C7）', () => {
    const ctx = { ...base, capabilities: { ...base.capabilities, aiMenu: false } };
    expect(aiContinueAvailability(ctx).hidden).toBe(true);
    expect(aiSelectionAvailability(ctx).hidden).toBe(true);
  });

  it('优先级：只读 > 冲突/恢复中 > 生成中', () => {
    expect(aiContinueAvailability({ ...base, readonly: true }).reason).toBe('当前标签只读');
    expect(aiContinueAvailability({ ...base, saveState: 'conflict' }).reason).toBe('先解决冲突');
    expect(aiContinueAvailability({ ...base, saveState: 'recovering' }).reason).toBe('先解决冲突');
    expect(aiContinueAvailability({ ...base, aiTaskRunning: true }).reason).toBe('生成中…');
  });

  it('无选区：续写可用，选区动作隐藏（D02）', () => {
    const empty = { ...base, snapshot: { from: 0, to: 0, text: '', baseVersion: 1 } };
    expect(aiContinueAvailability(empty).available).toBe(true);
    expect(aiSelectionAvailability(empty).hidden).toBe(true);
  });

  it('短选区（< 4 字符）：选区动作禁用并提示（D05）', () => {
    const short = { ...base, snapshot: { from: 0, to: 3, text: '三字', baseVersion: 1 } };
    expect(aiSelectionAvailability(short)).toEqual({ available: false, reason: '请选择更长的片段' });
  });
});

describe('runAiCommand（T23 发起链路）', () => {
  it('润色：默认语气 webnovel，携带选区与前后窗口', async () => {
    const { view, range } = createView();
    const { ctx, startAiTask, showToast } = makeContext(view, range);

    expect(await runAiCommand(ctx, 'polish')).toBe(true);
    expect(startAiTask).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'polish',
      from: range.from,
      to: range.to,
      selectionText: PARAGRAPHS[1],
      baseVersion: 7,
      tone: 'webnovel',
      windowBefore: PARAGRAPHS[0],
      windowAfter: PARAGRAPHS[2],
      candidates: 1,
    }));
    // 幂等键为 UUID
    expect(startAiTask.mock.calls[0]?.[0]?.clientRequestId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(showToast).toHaveBeenCalledWith('已发起 AI 润色，生成中…', { durationMs: 3000 });
    view.destroy();
  });

  it('润色：命中记忆语气时使用记忆值', async () => {
    const { view, range } = createView();
    const { ctx, startAiTask } = makeContext(view, range, { params: { 'ai.polish': { tone: 'concise' } } });
    await runAiCommand(ctx, 'polish');
    expect(startAiTask.mock.calls[0]?.[0]?.tone).toBe('concise');
    view.destroy();
  });

  it('扩写：默认 2×；记忆 0.6 时切换为缩写并传 0.6', async () => {
    const first = createView();
    const a = makeContext(first.view, first.range);
    await runAiCommand(a.ctx, 'expand');
    expect(a.startAiTask.mock.calls[0]?.[0]).toMatchObject({ mode: 'expand', ratio: 2 });
    first.view.destroy();

    const second = createView();
    const b = makeContext(second.view, second.range, { params: { 'ai.expand': { ratio: 0.6 } } });
    await runAiCommand(b.ctx, 'expand');
    expect(b.startAiTask.mock.calls[0]?.[0]).toMatchObject({ mode: 'condense', ratio: 0.6 });
    second.view.destroy();
  });

  it('续写：无选区语义，插入点取快照 to，selection_text 为空', async () => {
    const { view, range } = createView();
    const { ctx, startAiTask } = makeContext(view, range, {
      overrides: { snapshot: { from: range.to, to: range.to, text: '', baseVersion: 3 } },
    });
    await runAiCommand(ctx, 'continue');
    expect(startAiTask.mock.calls[0]?.[0]).toMatchObject({
      mode: 'continue',
      from: range.to,
      to: range.to,
      selectionText: '',
      baseVersion: 3,
    });
    view.destroy();
  });

  it('宿主未接线时提示「暂未就绪」，不静默降级', async () => {
    const { view, range } = createView();
    const { ctx, showToast } = makeContext(view, range);
    delete (ctx.host as Partial<EditorCommandHost>).startAiTask;
    expect(await runAiCommand(ctx, 'polish')).toBe(true);
    expect(showToast).toHaveBeenCalledWith('AI 生成暂未就绪', { durationMs: 0 });
    view.destroy();
  });

  it('发起失败时展示错误', async () => {
    const { view, range } = createView();
    const startAiTask = vi.fn().mockRejectedValue(new Error('上游限流'));
    const { ctx, showToast } = makeContext(view, range, { startAiTask });
    await runAiCommand(ctx, 'rewrite');
    expect(showToast).toHaveBeenCalledWith('上游限流', { durationMs: 0 });
    view.destroy();
  });

  it('超过 4000 字本地拦截，不发任务', async () => {
    const { view, range } = createView();
    const { ctx, startAiTask, showToast } = makeContext(view, range, {
      overrides: { snapshot: { from: range.from, to: range.to, text: '字'.repeat(4001), baseVersion: 1 } },
    });
    await runAiCommand(ctx, 'polish');
    expect(startAiTask).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('请缩小选区，AI 单次最多 4000 字', { durationMs: 0 });
    view.destroy();
  });

  it('选区上限取运行时设置：调到 6000 后 5000 字不再本地拦截', async () => {
    setRuntimeFeatureSettings({ 'writing.selection_max_chars': 6000 });
    const { view, range } = createView();
    const { ctx, startAiTask } = makeContext(view, range, {
      overrides: { snapshot: { from: range.from, to: range.to, text: '字'.repeat(5000), baseVersion: 1 } },
    });
    try {
      await runAiCommand(ctx, 'polish');
      expect(startAiTask).toHaveBeenCalledTimes(1);
    } finally {
      resetRuntimeFeatureSettings();
      view.destroy();
    }
  });
});

describe('上下文窗口与标签', () => {
  it('只取相邻顶层块，越界安全', () => {
    const { view, range } = createView();
    expect(collectContextWindows(view, range.from, range.to)).toEqual({
      before: PARAGRAPHS[0],
      after: PARAGRAPHS[2],
    });
    expect(collectContextWindows(view, 0, 0)).toEqual({ after: PARAGRAPHS[1] });
    view.destroy();
  });

  it('扩写/缩写父项标签随记忆切换', () => {
    expect(expandLabel({})).toBe('扩写 / 缩写…');
    expect(expandLabel({ 'ai.expand': { ratio: 2 } })).toBe('扩写（2×）');
    expect(expandLabel({ 'ai.expand': { ratio: 0.6 } })).toBe('缩写（0.6×）');
  });
});
