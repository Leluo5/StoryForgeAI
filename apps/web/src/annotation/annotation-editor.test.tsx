import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AnnotationRef, ProseMirrorNode } from '@storyforge/contracts';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { EditorPane } from '../editor/editor-pane';

beforeAll(() => {
  Range.prototype.getClientRects = (): DOMRectList => ({
    length: 0,
    item: () => null,
    [Symbol.iterator]: [][Symbol.iterator]
  }) as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});

const PID_A = '11111111-1111-4111-8111-111111111111';
const PID_B = '22222222-2222-4222-8222-222222222222';
const CHAPTER = '33333333-3333-4333-8333-333333333333';
const NOW = '2026-12-17T10:00:00Z';

function annotation(id: string, pid: string, kind: AnnotationRef['kind']): AnnotationRef {
  return {
    id,
    kind,
    chapter_id: CHAPTER,
    anchor: { type: 'paragraph', pid, excerpt: '' },
    source: {
      type: kind === 'knowledge_citation' ? 'knowledge_entry' : 'comment_thread',
      id: '44444444-4444-4444-8444-444444444444',
      label: '来源',
      status: 'active',
      jump: { surface: kind === 'knowledge_citation' ? 'knowledge' : 'comment', id: '44444444-4444-4444-8444-444444444444' }
    },
    state: 'active',
    stale: false,
    priority: kind === 'knowledge_citation' ? 'P2' : 'P0',
    form: kind === 'knowledge_citation' ? 'gutter' : 'inline',
    updated_at: NOW
  };
}

function document(): ProseMirrorNode {
  return {
    type: 'doc',
    content: [
      { type: 'paragraph', attrs: { pid: PID_A }, content: [{ type: 'text', text: '林远推门而入' }] },
      { type: 'paragraph', attrs: { pid: PID_B }, content: [{ type: 'text', text: '雪落满肩' }] }
    ]
  };
}

function renderPane(options: {
  enabled: boolean;
  annotations?: readonly AnnotationRef[];
  onOpenAnnotation?: (pid: string) => void;
}) {
  return render(
    <EditorPane
      initialDocument={document()}
      readOnly={false}
      onDocument={vi.fn()}
      onMarkdownDraft={vi.fn().mockResolvedValue(undefined)}
      annotationLayerEnabled={options.enabled}
      annotations={options.annotations}
      onOpenAnnotation={options.onOpenAnnotation}
    />
  );
}

describe('EditorPane 段落边注点（M-Ed-6 T07）', () => {
  it('draws one gutter widget per annotated paragraph when the layer is on', () => {
    const { container } = renderPane({
      enabled: true,
      annotations: [annotation('55555555-5555-4555-8555-555555555555', PID_A, 'comment'),
        annotation('66666666-6666-4666-8666-666666666666', PID_A, 'knowledge_citation'),
        annotation('77777777-7777-4777-8777-777777777777', PID_B, 'comment')]
    });
    const gutters = container.querySelectorAll('.annotation-gutter');
    expect(gutters).toHaveLength(2);
    const first = container.querySelector(`[data-annotation-pid="${PID_A}"]`);
    expect(first).toHaveAttribute('aria-label', '本段有 2 条批注：评论 1、知识引用 1');
    expect(container.querySelector(`[data-annotation-pid="${PID_B}"]`)).toHaveAttribute(
      'aria-label',
      '本段有 1 条批注：评论 1'
    );
  });

  it('renders nothing when editor.annotationLayer is off', () => {
    const { container } = renderPane({
      enabled: false,
      annotations: [annotation('55555555-5555-4555-8555-555555555555', PID_A, 'comment')]
    });
    expect(container.querySelectorAll('.annotation-gutter')).toHaveLength(0);
  });

  it('opens the panel on click without editing the document', async () => {
    const onOpenAnnotation = vi.fn();
    const onDocument = vi.fn();
    const { container } = render(
      <EditorPane
        initialDocument={document()}
        readOnly={false}
        onDocument={onDocument}
        onMarkdownDraft={vi.fn().mockResolvedValue(undefined)}
        annotationLayerEnabled
        annotations={[annotation('55555555-5555-4555-8555-555555555555', PID_A, 'comment')]}
        onOpenAnnotation={onOpenAnnotation}
      />
    );
    const gutter = container.querySelector<HTMLElement>(`[data-annotation-pid="${PID_A}"]`);
    expect(gutter).not.toBeNull();
    await userEvent.click(gutter!);
    expect(onOpenAnnotation).toHaveBeenCalledWith(PID_A);
    expect(onDocument).not.toHaveBeenCalled();
  });
});
