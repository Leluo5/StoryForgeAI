import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AnnotationRef } from '@storyforge/contracts';
import { describe, expect, it, vi } from 'vitest';
import {
  AnnotationPanel,
  annotationExcerpt,
  effectiveState,
  filterAnnotations,
  DEFAULT_ANNOTATION_FILTERS
} from './annotation-panel';

const CHAPTER = '11111111-1111-4111-8111-111111111111';
const NOW = '2026-12-17T10:00:00Z';

let counter = 0;
function ref(overrides: Partial<AnnotationRef> = {}): AnnotationRef {
  counter += 1;
  return {
    id: `99999999-9999-4999-8999-${String(counter).padStart(12, '0')}`,
    kind: 'comment',
    chapter_id: CHAPTER,
    anchor: { type: 'paragraph', pid: '22222222-2222-4222-8222-222222222222', excerpt: '林远推门而入' },
    source: {
      type: 'comment_thread',
      id: `88888888-8888-4888-8888-${String(counter).padStart(12, '0')}`,
      label: `评论 ${counter}`,
      status: 'open',
      jump: { surface: 'comment', id: `88888888-8888-4888-8888-${String(counter).padStart(12, '0')}` }
    },
    state: 'active',
    stale: false,
    priority: 'P0',
    form: 'inline',
    updated_at: NOW,
    ...overrides
  };
}

function knowledgeRef(overrides: Partial<AnnotationRef> = {}): AnnotationRef {
  return ref({
    kind: 'knowledge_citation',
    priority: 'P2',
    form: 'gutter',
    source: {
      type: 'knowledge_entry',
      id: '77777777-7777-4777-8777-777777777777',
      label: '林远人物设定',
      status: 'active',
      jump: { surface: 'knowledge', id: '77777777-7777-4777-8777-777777777777' }
    },
    ...overrides
  });
}

describe('filterAnnotations', () => {
  const annotations = [
    ref(),
    ref({ source: { ...ref().source, status: 'resolved' } }),
    ref({ kind: 'character_mark' }),
    knowledgeRef(),
    knowledgeRef({ state: 'detached' })
  ];

  it('filters by kind and effective state', () => {
    expect(filterAnnotations(annotations, DEFAULT_ANNOTATION_FILTERS)).toHaveLength(4);
    expect(filterAnnotations(annotations, { ...DEFAULT_ANNOTATION_FILTERS, kind: 'character' })).toHaveLength(1);
    expect(filterAnnotations(annotations, { ...DEFAULT_ANNOTATION_FILTERS, kind: 'knowledge' })).toHaveLength(1);
    expect(filterAnnotations(annotations, { ...DEFAULT_ANNOTATION_FILTERS, state: 'detached' })).toHaveLength(1);
  });

  it('treats stale annotations as invalid and honors unresolved-only for comments', () => {
    expect(effectiveState(ref({ stale: true }))).toBe('invalid');
    expect(filterAnnotations(annotations, { ...DEFAULT_ANNOTATION_FILTERS, unresolvedOnly: true })).toHaveLength(3);
  });
});

describe('annotationExcerpt', () => {
  it('reads excerpt from each anchor shape', () => {
    expect(annotationExcerpt(ref())).toBe('林远推门而入');
    expect(
      annotationExcerpt(
        ref({
          anchor: { type: 'range', offsetBase: 'doc', start: 0, end: 2, quote: '摘录', version: 1 }
        })
      )
    ).toBe('摘录');
    expect(annotationExcerpt(ref({ anchor: { type: 'chapter', excerpt: '整章' } }))).toBe('整章');
  });
});

describe('AnnotationPanel', () => {
  it('filters by kind/state and announces the visible count', async () => {
    const annotations = [ref(), ref({ kind: 'character_mark', source: { ...ref().source, label: '林墨' } }), knowledgeRef()];
    render(<AnnotationPanel annotations={annotations} />);
    expect(screen.getByRole('status')).toHaveTextContent('共 3 条批注');

    await userEvent.click(screen.getByRole('button', { name: '角色' }));
    expect(screen.getByRole('status')).toHaveTextContent('共 1 条批注');
    expect(screen.getByText('林墨')).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: '知识' }));
    expect(screen.getByRole('status')).toHaveTextContent('共 1 条批注');
    expect(screen.getByText('林远人物设定')).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: '已解除' }));
    expect(screen.getByRole('status')).toHaveTextContent('共 0 条批注');
  });

  it('shows the empty state when there is nothing to show', () => {
    render(<AnnotationPanel annotations={[]} />);
    expect(screen.getByText(/本章还没有批注。选中文字右键，或从知识面板引用到当前段落。/)).toBeVisible();
  });

  it('四类筛选逐一点击：全部 / 评论 / 角色 / 知识 均单选且计数正确', async () => {
    const annotations = [ref(), ref({ kind: 'character_mark', source: { ...ref().source, label: '林墨' } }), knowledgeRef()];
    render(<AnnotationPanel annotations={annotations} />);
    const cases = [
      ['全部', 3],
      ['评论', 1],
      ['角色', 1],
      ['知识', 1]
    ] as const;
    for (const [label, count] of cases) {
      const button = screen.getByRole('button', { name: label });
      await userEvent.click(button);
      expect(button).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByRole('status')).toHaveTextContent(`共 ${count} 条批注`);
    }
  });

  it('disables the creation entry in read-only tabs and on conflicts', () => {
    const { rerender } = render(<AnnotationPanel annotations={[]} readonly onCreateCitation={vi.fn()} />);
    const button = screen.getByRole('button', { name: /引用知识到当前段落/ });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '当前标签只读');

    rerender(<AnnotationPanel annotations={[]} conflict onCreateCitation={vi.fn()} />);
    expect(screen.getByRole('button', { name: /引用知识到当前段落/ })).toHaveAttribute('title', '先解决保存冲突');
  });

  it('jumps to the paragraph and opens the knowledge detail', async () => {
    const onJump = vi.fn();
    const onOpenSource = vi.fn();
    const onRetry = vi.fn();
    const annotation = knowledgeRef();
    render(
      <AnnotationPanel
        annotations={[annotation]}
        onJump={onJump}
        onOpenSource={onOpenSource}
        onRetry={onRetry}
      />
    );
    await userEvent.click(screen.getByRole('button', { name: '定位正文' }));
    expect(onJump).toHaveBeenCalledWith(annotation);
    await userEvent.click(screen.getByRole('button', { name: '查看知识条目' }));
    expect(onOpenSource).toHaveBeenCalledWith(annotation);
  });

  it('keeps invalid annotations visible with a readable state label and retry action', async () => {
    const onRetry = vi.fn();
    render(
      <AnnotationPanel
        annotations={[knowledgeRef({ state: 'source_missing', stale: false })]}
        error="批注加载失败"
        onRetry={onRetry}
      />
    );
    await userEvent.click(screen.getByRole('button', { name: '已失效' }));
    expect(screen.getByText('来源已失效')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
