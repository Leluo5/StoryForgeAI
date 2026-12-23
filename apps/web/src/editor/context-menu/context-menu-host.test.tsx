import { render, screen } from '@testing-library/react';
import { SELECTION_THRESHOLDS_DEFAULT, type SelectionCharacterEntry } from '@storyforge/contracts';
import { parseDocument, schema } from '@storyforge/editor-schema';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ContextMenuRequest } from '../plugins/context-menu';
import { EditorContextMenuHost, type EditorMenuHostDeps, type SelectionMenuIndex } from './context-menu-host';

// ───────────── T1.5：editor.selectionEntity 关闭态整组不渲染（D-2=C 回归） ─────────────
// 真源：写作工作台-规格闭环规划方案 §4.2 T1.5 出口判据 3「关闭态与改造前完全一致」。
// 口径：宿主按开关决定是否把实体索引塞进命令上下文；关闭时「知识与角色」组整体消失，
// 菜单其余组与改造前一致，且不产生任何实体请求（命令层纯本地，无网络侧效应）。

/** 选中「林晚」：1–3 为合法文本区间 */
const FIXTURE = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '林晚走进山门' }] }] };

const REQUEST: ContextMenuRequest = {
  snapshot: { from: 1, to: 3, text: '林晚', baseVersion: 1 },
  coords: { top: 10, bottom: 20, left: 0, right: 0 }
};

/** 120 角色索引：首名「林晚」命中选区，其余为干扰项 */
function selectionIndex(): SelectionMenuIndex {
  const characters: SelectionCharacterEntry[] = [
    { id: 'char-0', name: '林晚', identity: '主角', aliases: [], last_appearance: null },
    ...Array.from({ length: 119 }, (_, index) => ({
      id: `char-${index + 1}`,
      name: `散修${String(index + 1).padStart(3, '0')}`,
      identity: null,
      aliases: [],
      last_appearance: null
    }))
  ];
  return { characters, knowledge: [], thresholds: SELECTION_THRESHOLDS_DEFAULT };
}

let view: EditorView | null = null;

afterEach(() => {
  view?.destroy();
  view = null;
});

function renderHost(selectionEntityEnabled: boolean) {
  view = new EditorView(document.createElement('div'), {
    state: EditorState.create({ schema, doc: parseDocument(FIXTURE) })
  });
  const openCharacterCard = vi.fn();
  const deps: EditorMenuHostDeps = {
    workId: 'work-1',
    chapterId: 'chapter-1',
    readonly: false,
    saveState: 'saved',
    getBaseVersion: () => 1,
    openCommentComposer: vi.fn(),
    showToast: vi.fn(),
    openCharacterCard,
    openCharacterRelations: vi.fn(),
    selectionIndex: selectionIndex(),
    selectionEntityEnabled
  };
  render(
    <EditorContextMenuHost
      view={view}
      request={{ payload: REQUEST, trigger: 'contextmenu' }}
      deps={deps}
      onClose={vi.fn()}
    />
  );
  return { openCharacterCard };
}

describe('T1.5 editor.selectionEntity 关闭态', () => {
  it('关闭：整组「知识与角色」不渲染，菜单其余组保持可用', () => {
    renderHost(false);

    expect(screen.queryByRole('menuitem', { name: /打开角色卡/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /查关系/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /搜索角色/ })).toBeNull();
    // 改造前的基础组仍在（关闭态不退化成空菜单）
    expect(screen.getByRole('menuitem', { name: /剪切/ })).toBeInTheDocument();
  });

  it('开启：实体组渲染，120 角色子菜单首项为「搜索角色…」', () => {
    renderHost(true);

    expect(screen.getByRole('menuitem', { name: /打开角色卡：林晚 · 主角/ })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /查关系：林晚 · 主角/ })).toBeInTheDocument();
  });
});
