import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseDocument, schema } from '@storyforge/editor-schema';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { createEditorCommandRegistry } from '../commands/registry';
import { buildGranularityTree, createGranularityRegistry } from '../commands/granularity';
import { buildCommandTree } from '../commands/tree';
import { EditorContextMenuHost, type EditorMenuHostDeps } from '../context-menu/context-menu-host';
import type { ContextMenuRequest } from '../plugins/context-menu';
import type { AiSelectionTaskInput, EditorCommandContext, EntityMatch } from '../types';
import { buildSelectionMetadata } from './selection-metadata';
import { buildEntityIndex, matchEntities } from './entity-index';

// ───────────── M3c-14 T07：四开关矩阵、150ms 门禁与回滚演练（SEL-03/SEL-04） ─────────────

const DIALOGUE = '“你来了。”他说，“坐吧。”';

function request(text = DIALOGUE, from = 5, to = 25): { payload: ContextMenuRequest; trigger: 'contextmenu' } {
  return {
    payload: { snapshot: { from, to, text, baseVersion: 1 }, coords: { top: 40, bottom: 40, left: 40, right: 40 } },
    trigger: 'contextmenu',
  };
}

function fakeView(): EditorView {
  return {
    focus: vi.fn(),
    state: { doc: { content: { size: 100 } }, selection: { from: 5, to: 25 }, tr: { setSelection: vi.fn(() => ({})) } },
    dispatch: vi.fn(),
  } as unknown as EditorView;
}

const CHARACTER: EntityMatch = {
  id: 'char-1',
  kind: 'character',
  name: '沈砚',
  subtitle: '军师',
  confidence: 0.95,
  matchedBy: 'exact',
};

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

function renderMenu(menuDeps: EditorMenuHostDeps, menuRequest = request()): string[] {
  render(<EditorContextMenuHost view={fakeView()} request={menuRequest} deps={menuDeps} onClose={vi.fn()} />);
  return screen.getAllByRole('menuitem').map((item) => item.textContent ?? '');
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('四开关默认关：菜单回到 M-Ed-1/2 现状（SEL-04）', () => {
  it('全关时无推荐项、无实体动作、无耗时档位、无首次提示', () => {
    const showToast = vi.fn();
    const labels = renderMenu(deps({
      showToast,
      selectionFlags: { semantic: false, entities: false, granularity: false, discover: false },
      matchEntityCandidates: () => [CHARACTER],
    }));
    expect(labels.some((label) => label.includes('推荐'))).toBe(false);
    expect(labels.some((label) => label.includes('打开角色卡'))).toBe(false);
    expect(labels.some((label) => label.includes('约 '))).toBe(false);
    expect(showToast).not.toHaveBeenCalled();
  });
});

describe('四开关独立开启（逐项回退口径）', () => {
  it('只开 selection.semantic：对话出现「改语气 / 加潜台词」，主组顺序不变', () => {
    const labels = renderMenu(deps({
      selectionFlags: { semantic: true, entities: false, granularity: false, discover: false },
      matchEntityCandidates: () => [CHARACTER],
    }));
    expect(labels.some((label) => label.includes('改语气'))).toBe(true);
    expect(labels.some((label) => label.includes('加潜台词'))).toBe(true);
    // 未开实体联动：不出现角色动作
    expect(labels.some((label) => label.includes('打开角色卡'))).toBe(false);
    // 主组仍在（润色/改写）
    expect(labels.some((label) => label.includes('润色'))).toBe(true);
    expect(labels.indexOf(labels.find((label) => label.includes('润色')) ?? '')).toBeLessThan(
      labels.indexOf(labels.find((label) => label.includes('改语气')) ?? '')
    );
  });

  it('只开 selection.entities：命中角色出现动作，关闭语义化不插语义推荐', () => {
    const labels = renderMenu(deps({
      selectionFlags: { semantic: false, entities: true, granularity: false, discover: false },
      matchEntityCandidates: (text) => (text.includes('沈砚') ? [CHARACTER] : []),
    }), request('沈砚'));
    expect(labels.some((label) => label.includes('打开角色卡'))).toBe(true);
    expect(labels.some((label) => label.includes('查关系'))).toBe(true);
    expect(labels.some((label) => label.includes('改语气'))).toBe(false);
  });

  it('只开 selection.discover：有首次提示与耗时档位，不插推荐', () => {
    const showToast = vi.fn();
    const labels = renderMenu(deps({
      showToast,
      selectionFlags: { semantic: false, entities: false, granularity: false, discover: true },
    }));
    expect(showToast).toHaveBeenCalledWith('右键或划词可调用 AI', { durationMs: 4000 });
    expect(labels.some((label) => label.includes('约 '))).toBe(true);
    expect(labels.some((label) => label.includes('改语气'))).toBe(false);
  });

  it('只开 selection.granularity：注册表提供三种粒度组，编辑器菜单不变', () => {
    const labels = renderMenu(deps({
      selectionFlags: { semantic: false, entities: false, granularity: true, discover: false },
    }));
    expect(labels.some((label) => label.includes('推荐'))).toBe(false);

    const registry = createGranularityRegistry();
    const context: EditorCommandContext = {
      snapshot: { from: 5, to: 25, text: DIALOGUE, baseVersion: 1 },
      readonly: false,
      saveState: 'saved',
      aiTaskRunning: false,
      capabilities: { knowledge: true, recommend: true, roleMarks: true, aiMenu: true },
      params: {},
    };
    const chapterIds = buildGranularityTree('chapter', context, registry).flatMap((group) =>
      group.items.map((item) => item.id)
    );
    expect(new Set(chapterIds)).toEqual(new Set(['edit.copy', 'export.copyMarkdown']));
  });
});

describe('组合与回滚', () => {
  it('语义化 + 实体联动同时开启：语义推荐与实体动作并存且不重复', () => {
    const labels = renderMenu(deps({
      selectionFlags: { semantic: true, entities: true, granularity: false, discover: false },
      matchEntityCandidates: () => [CHARACTER],
    }), request('沈砚'));
    expect(labels.filter((label) => label.includes('打开角色卡'))).toHaveLength(1);
    expect(labels.some((label) => label.includes('推荐'))).toBe(true);
  });

  it('回滚演练：全开后逐项关闭，最终与全关菜单一致', () => {
    const off = renderMenu(deps({
      selectionFlags: { semantic: false, entities: false, granularity: false, discover: false },
    }));
    cleanup();
    localStorage.clear();
    // 全开
    const on = renderMenu(deps({
      selectionFlags: { semantic: true, entities: true, granularity: true, discover: true },
      matchEntityCandidates: () => [CHARACTER],
    }));
    expect(on.join('|')).not.toBe(off.join('|'));
    cleanup();
    localStorage.clear();
    // 逐项关闭后回到全关
    const rolledBack = renderMenu(deps({
      selectionFlags: { semantic: false, entities: false, granularity: false, discover: false },
      matchEntityCandidates: () => [CHARACTER],
    }));
    expect(rolledBack).toEqual(off);
  });
});

describe('推荐项可执行（三入口同一注册表）', () => {
  it('点击「改语气」经命令层发起 AI 任务', async () => {
    const startAiTask = vi.fn(async (_input: AiSelectionTaskInput) => true);
    // 用真实 ProseMirror 视图（命令层要解析上下文窗口与恢复选区）
    const host = document.createElement('div');
    document.body.appendChild(host);
    const view = new EditorView(host, {
      state: EditorState.create({
        schema,
        doc: parseDocument({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: DIALOGUE }] }] })
      })
    });
    render(
      <EditorContextMenuHost
        view={view}
        request={request()}
        deps={deps({
          startAiTask,
          selectionFlags: { semantic: true, entities: false, granularity: false, discover: false },
        })}
        onClose={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('menuitem', { name: /改语气/ }));
    await waitFor(() => expect(startAiTask).toHaveBeenCalledTimes(1));
    const input = startAiTask.mock.calls[0]?.[0];
    expect(input?.mode).toBe('polish');
    expect(input?.selectionText).toBe(DIALOGUE);
  });
});

describe('性能门禁（SEL-03：分类 + 匹配 + 构建 ≤150ms）', () => {
  it('4,900 字选区 + 2,000 条实体索引仍在预算内', () => {
    const characters = Array.from({ length: 1000 }, (_, index) => ({
      id: `char-${index}`,
      name: `角色${index}号`,
      aliases: [`别名${index}`],
      identity: '身份',
    })) as never[];
    const entries = Array.from({ length: 1000 }, (_, index) => ({
      id: `entry-${index}`,
      title: `设定${index}号`,
      tags: [`标签${index}`],
      entry_type: 'setting',
    })) as never[];
    const index = buildEntityIndex({ characters, entries });
    const text = `“你来了。”他说。${'夜色沉沉，风从窗缝钻进来。'.repeat(340)}`.slice(0, 4900);
    const registry = createEditorCommandRegistry();

    const measure = (): number => {
      const startedAt = performance.now();
      const entityMatches = matchEntities(text, index);
      const metadata = buildSelectionMetadata({
        text,
        flags: { semantic: true, entities: true, granularity: true, discover: true },
        entityMatches,
      });
      buildCommandTree(
        {
          snapshot: { from: 0, to: text.length, text, baseVersion: 1 },
          readonly: false,
          saveState: 'saved',
          aiTaskRunning: false,
          capabilities: { knowledge: true, recommend: true, roleMarks: true, aiMenu: true },
          params: {},
          ...(metadata !== undefined && { selection: metadata }),
          discover: true,
        },
        registry
      );
      return performance.now() - startedAt;
    };

    measure(); // 预热
    const durations = Array.from({ length: 3 }, measure);
    for (const duration of durations) expect(duration).toBeLessThan(150);
  });

  it('>5,000 字选区跳过分类，菜单照常打开', () => {
    const huge = '风冷光暗'.repeat(1300);
    const labels = renderMenu(deps({
      selectionFlags: { semantic: true, entities: false, granularity: false, discover: false },
    }), request(huge, 0, huge.length));
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.some((label) => label.includes('推荐'))).toBe(false);
  });
});
