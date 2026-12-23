import { parseDocument } from '@storyforge/editor-schema';
import type { AnnotationRef } from '@storyforge/contracts';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { describe, expect, it, vi } from 'vitest';
import { buildParagraphIndex } from './annotation-index';
import { AnnotationGutterSource, ANNOTATION_GUTTER_DATA_ATTR, buildAnnotationGutter } from './annotation-gutter';

const CHAPTER = '11111111-1111-4111-8111-111111111111';
const NOW = '2026-12-17T10:00:00Z';
const PIDS = Array.from({ length: 8 }, (_, index) => `0000000${index}-0000-4000-8000-00000000000${index}`);

let counter = 0;
function nextId(): string {
  counter += 1;
  return `88888888-8888-4888-8888-${String(counter).padStart(12, '0')}`;
}

function makeRef(pid: string, overrides: Partial<AnnotationRef> = {}): AnnotationRef {
  return {
    id: nextId(),
    kind: 'comment',
    chapter_id: CHAPTER,
    anchor: { type: 'paragraph', pid, excerpt: '' },
    source: {
      type: 'comment_thread',
      id: nextId(),
      label: '评论',
      status: 'open',
      jump: { surface: 'comment', id: nextId() }
    },
    state: 'active',
    stale: false,
    priority: 'P0',
    form: 'inline',
    updated_at: NOW,
    ...overrides
  };
}

function documentWith(texts: readonly string[]) {
  return parseDocument({
    type: 'doc',
    content: texts.map((text, index) => ({
      type: 'paragraph',
      attrs: { pid: PIDS[index] },
      content: text ? [{ type: 'text', text }] : []
    }))
  });
}

function renderGutter(
  doc: ReturnType<typeof documentWith>,
  annotations: readonly AnnotationRef[],
  options: { range?: { from: number; to: number }; maxWidgets?: number; onOpen?: (pid: string) => void } = {}
) {
  const view = new EditorView(document.createElement('div'), {
    state: EditorState.create({ doc }),
    decorations: () => buildAnnotationGutter(doc, annotations, options)
  });
  document.body.append(view.dom);
  return view;
}

describe('buildAnnotationGutter', () => {
  it('renders exactly one widget per annotated paragraph with a type/count label', () => {
    const doc = documentWith(['AAA', 'BBB', 'CCC']);
    const view = renderGutter(doc, [makeRef(PIDS[0]!), makeRef(PIDS[0]!), makeRef(PIDS[1]!)]);
    const buttons = view.dom.querySelectorAll<HTMLElement>(`.${'annotation-gutter'}`);
    expect(buttons).toHaveLength(2);
    const first = view.dom.querySelector<HTMLElement>(`[${ANNOTATION_GUTTER_DATA_ATTR}="${PIDS[0]}"]`);
    expect(first).not.toBeNull();
    expect(first?.tagName).toBe('BUTTON');
    expect(first?.getAttribute('aria-label')).toBe('本段有 2 条批注：评论 2');
    expect(first?.textContent).toContain('2');
    view.destroy();
  });

  it('does not move the selection and only opens the panel on click', () => {
    const doc = documentWith(['AAA']);
    const onOpen = vi.fn();
    const view = renderGutter(doc, [makeRef(PIDS[0]!)], { onOpen });
    const before = view.state.selection.from;
    const button = view.dom.querySelector<HTMLElement>('[data-annotation-pid]');
    button?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    button?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(onOpen).toHaveBeenCalledWith(PIDS[0]);
    expect(view.state.selection.from).toBe(before);
    view.destroy();
  });

  it('only renders paragraphs intersecting the viewport range', () => {
    const doc = documentWith(['AAA', 'BBB', 'CCC']);
    const index = buildParagraphIndex(doc);
    const second = index.paragraphs[1]!;
    const view = renderGutter(doc, [makeRef(PIDS[0]!), makeRef(PIDS[1]!), makeRef(PIDS[2]!)], {
      range: { from: second.from, to: second.to }
    });
    const buttons = view.dom.querySelectorAll('[data-annotation-pid]');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.getAttribute('data-annotation-pid')).toBe(PIDS[1]);
    view.destroy();
  });

  it('honors the widget budget', () => {
    const doc = documentWith(['AAA', 'BBB', 'CCC']);
    const set = buildAnnotationGutter(doc, [makeRef(PIDS[0]!), makeRef(PIDS[1]!), makeRef(PIDS[2]!)], {
      maxWidgets: 2
    });
    expect(set.find()).toHaveLength(2);
  });

  it('skips stale / inactive annotations and chapter anchors', () => {
    const doc = documentWith(['AAA', 'BBB']);
    const set = buildAnnotationGutter(doc, [
      makeRef(PIDS[0]!, { stale: true }),
      makeRef(PIDS[1]!, { state: 'detached' }),
      makeRef(PIDS[1]!, { anchor: { type: 'chapter', excerpt: '整章' } })
    ]);
    expect(set.find()).toHaveLength(0);
  });

  it('shows only the start and end paragraph for comments covering more than 5 blocks', () => {
    const doc = documentWith(['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'GGG']);
    const index = buildParagraphIndex(doc);
    const anchor = {
      type: 'range' as const,
      offsetBase: 'doc' as const,
      start_pid: null,
      end_pid: null,
      start: index.paragraphs[0]!.from,
      end: index.paragraphs[6]!.to,
      version: 1
    };
    const set = buildAnnotationGutter(doc, [makeRef(PIDS[0]!, { anchor })]);
    expect(set.find()).toHaveLength(2);
    expect(set.find().map((decoration) => decoration.from)).toEqual([index.paragraphs[0]!.from, index.paragraphs[6]!.from]);
  });

  it('reuses the cached decoration set until annotations or the viewport change', () => {
    const doc = documentWith(['AAA', 'BBB']);
    const source = new AnnotationGutterSource();
    expect(source.setAnnotations(undefined)).toBe(false);
    const annotation = makeRef(PIDS[0]!);
    expect(source.setAnnotations([annotation])).toBe(true);
    expect(source.setAnnotations([annotation])).toBe(false);

    const state = EditorState.create({ doc });
    const first = source.decorations(state);
    expect(source.decorations(state)).toBe(first);
    source.setAnnotations([annotation, makeRef(PIDS[1]!)]);
    expect(source.decorations(state)).not.toBe(first);
  });
});

describe('边注点随文档变更重建（T1.3）', () => {
  it('rebuilds widget positions after an edit and matches a cold build', () => {
    const doc = documentWith(['AAA', 'BBB', 'CCC']);
    const index = buildParagraphIndex(doc);
    const viewport = { from: index.paragraphs[0]!.from, to: index.paragraphs[2]!.to };
    const refs = [makeRef(PIDS[0]!), makeRef(PIDS[1]!)];
    const source = new AnnotationGutterSource();
    source.setAnnotations(refs);
    const state = EditorState.create({ doc });
    const first = source.decorations(state, { range: viewport });
    expect(first.find()).toHaveLength(2);

    // 首段插入文本：后段整体位移，索引缓存必须失效到新文档
    const edited = state.apply(state.tr.insertText('ZZ', index.paragraphs[0]!.from));
    const rebuilt = source.decorations(edited, { range: viewport });
    expect(rebuilt).not.toBe(first);
    const cold = buildAnnotationGutter(edited.doc, refs, { range: viewport });
    expect(rebuilt.find().map((decoration) => decoration.from)).toEqual(cold.find().map((decoration) => decoration.from));
    expect(rebuilt.find()).toHaveLength(2);
    expect(rebuilt.find()[1]!.from).toBe(index.paragraphs[1]!.from + 2);
  });

  it('hides the widget once an edit turns the anchor stale', () => {
    const doc = documentWith(['AAA', 'BBB']);
    const index = buildParagraphIndex(doc);
    const refs = [makeRef(PIDS[0]!, { anchor: { type: 'paragraph', pid: PIDS[0]!, excerpt: 'AAA' } }), makeRef(PIDS[1]!)];
    const source = new AnnotationGutterSource();
    source.setAnnotations(refs);
    const state = EditorState.create({ doc });
    expect(source.decorations(state).find()).toHaveLength(2);
    // 首段正文改掉后摘录校验失败，边注点按 D19 不再渲染
    const edited = state.apply(state.tr.insertText('QQQ', index.paragraphs[0]!.from, index.paragraphs[0]!.to));
    const rebuilt = source.decorations(edited);
    expect(rebuilt.find().map((decoration) => decoration.from)).toEqual([index.paragraphs[1]!.from]);
  });
});

describe('边注点性能门禁（D06）', () => {
  it('2 万字 / 500 锚点在视口内构建 P95 达标（本地 4ms / CI 放宽）', () => {
    const texts = Array.from({ length: 500 }, (_, index) => `${String(index).padStart(3, '0')}${'雪'.repeat(37)}`);
    const pids = Array.from({ length: 500 }, (_, index) => `00000000-0000-4000-9000-${String(index).padStart(12, '0')}`);
    const doc = parseDocument({
      type: 'doc',
      content: texts.map((text, index) => ({
        type: 'paragraph',
        attrs: { pid: pids[index] },
        content: [{ type: 'text', text }]
      }))
    });
    const annotations = pids.map((pid) => makeRef(pid));
    const index = buildParagraphIndex(doc);
    const viewport = { from: index.paragraphs[0]!.from, to: index.paragraphs[19]!.to };

    // 阈值口径：本地按设计 02 §八 严格 4ms；共享 runner 实测 P95 5.909ms（CPU 争抢），
    // CI 放宽到 12ms（约 2x 实测），仍可拦截算法级回归（>3x）；本地不放宽，避免掩盖退化。
    const isCi = typeof process.env.CI === 'string' && process.env.CI !== '' && process.env.CI !== 'false';
    const p95BudgetMs = isCi ? 12 : 4;

    const run = (): number => {
      const startedAt = performance.now();
      const set = buildAnnotationGutter(doc, annotations, { range: viewport });
      // 视口内 ≤ 20 个段落，对应 ≤20 个 widget（DOM ≤500/屏 的一个数量级余量）
      expect(set.find().length).toBeLessThanOrEqual(20);
      return performance.now() - startedAt;
    };
    // 3 次预热 + 30 次采样取 P95，减少冷启动与单次抖动对分位值的影响
    for (let i = 0; i < 3; i += 1) run();
    const samples = Array.from({ length: 30 }, run).sort((a, b) => a - b);
    const p95Index = Math.max(0, Math.ceil(samples.length * 0.95) - 1);
    const p95 = samples[p95Index]!;
    // 实测值先落日志，出口回执可直接引用（T1.2）；打印不改变断言口径
    console.info(
      `[annotation-gutter] P95=${p95.toFixed(2)}ms budget=${p95BudgetMs}ms samples=${samples.length} ci=${isCi ? 'yes' : 'no'}`
    );
    expect(p95).toBeLessThan(p95BudgetMs);
  });
});
