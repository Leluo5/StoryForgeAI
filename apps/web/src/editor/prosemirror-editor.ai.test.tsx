import { createRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import type { Candidate, ProseMirrorNode } from '@storyforge/contracts';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ProseMirrorEditor, type AiPreviewView, type ProseMirrorEditorHandle } from './prosemirror-editor';

// ───────────────────────────── T25 接线：预览只做装饰（D13/D16/D22） ─────────────────────────────
// 断言：候选以 widget 渲染、正文未被写入、操作条回调正确、「下一条」按候选数出现。

beforeAll(() => {
  Range.prototype.getClientRects = (): DOMRectList => ({
    length: 0,
    item: () => null,
    [Symbol.iterator]: [][Symbol.iterator]
  }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

const DOC: ProseMirrorNode = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      attrs: { pid: '33333333-3333-4333-8333-333333333333' },
      content: [{ type: 'text', text: '夜色漫过城楼，他握紧刀柄。' }]
    }
  ]
};

function candidate(index: number): Candidate {
  return {
    candidate_id: `candidate-${index}`,
    index,
    kind: index === 0 ? 'replace' : 'insert',
    text: `AI 候选 ${index + 1}`,
    from: 0,
    to: 0,
    finish_reason: 'stop'
  };
}

function renderWithPreview(preview: AiPreviewView, onDocument = vi.fn()) {
  const ref = createRef<ProseMirrorEditorHandle>();
  const view = render(
    <ProseMirrorEditor ref={ref} initialDocument={DOC} readOnly={false} onDocument={onDocument} aiPreview={preview} />
  );
  return { ...view, onDocument, ref };
}

function previewProps(overrides: Partial<AiPreviewView> = {}): AiPreviewView {
  return {
    anchor: { from: 1, to: 7 },
    candidates: [candidate(0)],
    activeIndex: 0,
    onAccept: vi.fn(),
    onReject: vi.fn(),
    onRegenerate: vi.fn(),
    onNext: vi.fn(),
    ...overrides
  };
}

describe('ProseMirrorEditor AI 预览接线（T25）', () => {
  it('在快照位置渲染候选与操作条，正文零写入（D13/D22）', () => {
    const { container, onDocument, ref } = renderWithPreview(previewProps());

    const block = container.querySelector('.ai-candidate-preview');
    expect(block).not.toBeNull();
    expect(container.querySelector('.ai-candidate-text')?.textContent).toBe('AI 候选 1');
    // D22：预览只是装饰，doc 模型仍是原文且没有触发保存
    const doc = ref.current?.getView()?.state.doc;
    const docText = doc?.textBetween(0, doc.content.size, '\n', '\n') ?? '';
    expect(docText).toContain('夜色漫过城楼');
    expect(docText).not.toContain('AI 候选 1');
    expect(onDocument).not.toHaveBeenCalled();
  });

  it('操作条回调携带 candidate_id', () => {
    const props = previewProps();
    renderWithPreview(props);

    fireEvent.click(screen.getByRole('button', { name: '接受候选 1' }));
    expect(props.onAccept).toHaveBeenCalledWith('candidate-0');
    fireEvent.click(screen.getByRole('button', { name: '拒绝候选 1' }));
    expect(props.onReject).toHaveBeenCalledWith('candidate-0');
    fireEvent.click(screen.getByRole('button', { name: '重新生成候选' }));
    expect(props.onRegenerate).toHaveBeenCalled();
  });

  it('多条候选时出现「下一条」，单条时不出现（D16）', () => {
    const multi = previewProps({ candidates: [candidate(0), candidate(1), candidate(2)] });
    const { unmount } = renderWithPreview(multi);
    fireEvent.click(screen.getByRole('button', { name: /切换到下一条候选/ }));
    expect(multi.onNext).toHaveBeenCalled();
    unmount();

    renderWithPreview(previewProps());
    expect(screen.queryByRole('button', { name: /切换到下一条候选/ })).toBeNull();
  });

  it('最后一条候选时「下一条」禁用，不循环（D16）', () => {
    renderWithPreview(previewProps({
      candidates: [candidate(0), candidate(1), candidate(2)],
      activeIndex: 2
    }));
    expect(screen.getByRole('button', { name: /切换到下一条候选/ })).toBeDisabled();
  });

  it('无候选时不渲染预览', () => {
    const { container } = renderWithPreview(previewProps({ candidates: [] }));
    expect(container.querySelector('.ai-candidate-preview')).toBeNull();
  });
});
