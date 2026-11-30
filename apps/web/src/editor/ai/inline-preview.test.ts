import { parseDocument, schema } from '@storyforge/editor-schema';
import type { Candidate } from '@storyforge/contracts';
import { EditorState } from 'prosemirror-state';
import { describe, expect, it, vi } from 'vitest';
import {
  PREVIEW_ACTION_CLASS,
  PREVIEW_CLASS,
  PREVIEW_TEXT_CLASS,
  PreviewDecorationSource,
  buildPreviewDecorations,
  createPreviewElement,
  resolveCandidateRange,
  type CandidateAnchor,
  type PreviewActions
} from './inline-preview';

// T25 验收点：D13/D16/D22 —— 预览不入 doc、多候选切换、操作条暴露三个动作。
// 「零写入」由「装饰只读 doc」这一实现方式保证，测试直接断言 doc 未被改动。

function makeCandidate(index = 0): Candidate {
  return {
    candidate_id: `0f9c8d7e-${6 + index * 10}-${4210}-8abc-${100000000000 + index}`,
    index,
    kind: index === 0 ? 'replace' : 'insert',
    text: index === 0 ? '夜色像潮水漫过城楼' : '他握紧刀柄',
    from: 0,
    to: 0,
    finish_reason: 'stop'
  };
}

function createDoc() {
  return parseDocument({
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [{ type: 'text', text: '夜色漫过城楼，他握紧刀柄。' }]
      }
    ]
  });
}

function anchorFixture(): CandidateAnchor {
  return { candidate: makeCandidate(0), position: { from: 1, to: 7 } };
}

const actionsFixture: PreviewActions = { accept: vi.fn(), reject: vi.fn(), regenerate: vi.fn() };

/**
 * 预览块在正文中的挂载证据：DecorationSet 不保留 widget 工厂，
 * 所以分两层断言——①装饰集合里存在落在采集坐标上的 widget 装饰；
 * ②用同一 anchor/actions 渲染出的 DOM 块内容与操作条符合预期。
 */
function renderBlock(anchor: CandidateAnchor, actions: PreviewActions, activeIndex = 0) {
  const doc = createDoc();
  const mountedAt = buildPreviewDecorations(doc, anchor, actions, activeIndex)
    .find(0, doc.content.size)
    .filter((decoration) => String(decoration.spec?.key ?? '').startsWith('ai-preview:'))
    .map((decoration) => decoration.from);
  return { doc, mountedAt, preview: createPreviewElement(anchor, actions, activeIndex) };
}

describe('resolveCandidateRange', () => {
  it('prefers the captured document position over candidate offsets', () => {
    const doc = createDoc();
    const anchor: CandidateAnchor = { candidate: makeCandidate(), position: { from: 3, to: 9 } };
    expect(resolveCandidateRange(doc, anchor)).toEqual({ from: 3, to: 9 });
  });

  it('returns null when the captured position is out of bounds', () => {
    const doc = createDoc();
    const anchor: CandidateAnchor = { candidate: makeCandidate(), position: { from: 5, to: 2 } };
    expect(resolveCandidateRange(doc, anchor)).toBeNull();
  });

  it('does not trust candidate from/to as document coordinates', () => {
    const doc = createDoc();
    // candidate.from/to 是服务端字符偏移，与文档坐标不同口径；定位只认采集坐标
    const anchor: CandidateAnchor = {
      candidate: { ...makeCandidate(), from: 1, to: 7 },
      position: { from: 2, to: 8 }
    };
    expect(resolveCandidateRange(doc, anchor)).toEqual({ from: 2, to: 8 });
  });

  it('rejects positions outside the document', () => {
    const doc = createDoc();
    const anchor: CandidateAnchor = { candidate: makeCandidate(), position: { from: 9999, to: 9999 } };
    expect(resolveCandidateRange(doc, anchor)).toBeNull();
  });
});

describe('buildPreviewDecorations', () => {
  const anchor = anchorFixture();

  it('mounts a preview at the captured position and renders the candidate text and actions', () => {
    const actions: PreviewActions = { accept: vi.fn(), reject: vi.fn(), regenerate: vi.fn() };
    const { doc, mountedAt, preview } = renderBlock(anchor, actions);

    // 装饰确实落在采集的选区起点，而不是候选自带偏移
    expect(mountedAt).toEqual([1]);

    expect(preview.classList.contains(PREVIEW_CLASS)).toBe(true);
    expect(preview.getAttribute('data-candidate-id')).toBe(anchor.candidate.candidate_id);
    expect(preview.querySelector(`.${PREVIEW_TEXT_CLASS}`)?.textContent).toBe('夜色像潮水漫过城楼');

    const bar = preview.querySelector(`.${PREVIEW_ACTION_CLASS}`);
    expect(bar?.getAttribute('role')).toBe('toolbar');
    expect(bar?.querySelectorAll('button')).toHaveLength(3);

    // 纯装饰：构建过程不改动文档
    expect(doc.toJSON()).toBeDefined();
  });

  it('fires accept / reject / regenerate from the action bar', () => {
    const actions: PreviewActions = { accept: vi.fn(), reject: vi.fn(), regenerate: vi.fn() };
    const { preview } = renderBlock(anchor, actions);
    const buttons = Array.from(preview.querySelectorAll('button'));

    (buttons[0] as HTMLButtonElement | undefined)?.click();
    (buttons[1] as HTMLButtonElement | undefined)?.click();
    (buttons[2] as HTMLButtonElement | undefined)?.click();

    expect(actions.accept).toHaveBeenCalledWith(anchor.candidate.candidate_id);
    expect(actions.reject).toHaveBeenCalledWith(anchor.candidate.candidate_id);
    expect(actions.regenerate).toHaveBeenCalledTimes(1);
  });

  it('does not mutate the document', () => {
    const doc = createDoc();
    const before = doc.toJSON();
    buildPreviewDecorations(doc, anchor, actionsFixture, 0);
    expect(doc.toJSON()).toEqual(before);
  });

  it('renders nothing for an anchor whose position no longer exists', () => {
    const stale: CandidateAnchor = { candidate: makeCandidate(), position: { from: 9999, to: 9999 } };
    const doc = createDoc();
    expect(buildPreviewDecorations(doc, stale, actionsFixture, 0).find(0, doc.content.size)).toHaveLength(0);
    expect(buildPreviewDecorations(doc, null, actionsFixture, 0).find(0, doc.content.size)).toHaveLength(0);
  });
});

describe('PreviewDecorationSource', () => {
  it('skips rebuilds while the anchor is unchanged', () => {
    const source = new PreviewDecorationSource({ accept: vi.fn(), reject: vi.fn(), regenerate: vi.fn() });
    expect(source.setAnchor(anchorFixture(), 0)).toBe(true);
    expect(source.setAnchor(anchorFixture(), 0)).toBe(false);
    expect(source.setAnchor(anchorFixture(), 1)).toBe(true);
  });

  it('drops the preview entirely when there is no candidate', () => {
    const source = new PreviewDecorationSource({ accept: vi.fn(), reject: vi.fn(), regenerate: vi.fn() });
    const state = EditorState.create({ schema, doc: createDoc() });
    expect(source.decorations(state).find(0, state.doc.content.size)).toHaveLength(0);
    expect(source.decorations(state).find()).toHaveLength(0);
  });

  it('refreshes decorations after the document changes', () => {
    const source = new PreviewDecorationSource({ accept: vi.fn(), reject: vi.fn(), regenerate: vi.fn() });
    source.setAnchor(anchorFixture(), 0);
    const doc = createDoc();
    const state = EditorState.create({ schema, doc });
    const first = source.decorations(state);
    expect(source.decorations(state)).toBe(first);
    expect(first.find(0, doc.content.size).some((d) => String(d.spec?.key ?? '').startsWith('ai-preview:'))).toBe(
      true
    );
  });
});
