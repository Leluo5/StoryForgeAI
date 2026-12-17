import { describe, expect, it } from 'vitest';
import {
  ANNOTATION_KIND_SOURCE,
  ANNOTATION_QUOTE_MAX,
  CHAPTER_ANNOTATIONS_MAX,
  annotationAnchorSchema,
  annotationRefSchema,
  chapterAnnotationsQuerySchema,
  chapterAnnotationsResponseSchema
} from './annotation';

const id = () => crypto.randomUUID();

const baseRef = {
  id: id(),
  kind: 'knowledge_citation' as const,
  chapter_id: id(),
  anchor: { type: 'paragraph' as const, pid: id(), excerpt: '林远推门而入，雪落满肩。' },
  source: {
    type: 'knowledge_entry' as const,
    id: id(),
    label: '林远人物设定',
    status: 'active',
    jump: { surface: 'knowledge' as const, id: id() }
  },
  state: 'active' as const,
  stale: false,
  priority: 'P2' as const,
  form: 'gutter' as const,
  updated_at: '2026-12-02T10:00:00.000Z'
};

describe('M-Ed-6 T01 批注契约', () => {
  it('七类 kind 均可解析，kind → source.type 映射完整', () => {
    for (const kind of Object.keys(ANNOTATION_KIND_SOURCE) as Array<keyof typeof ANNOTATION_KIND_SOURCE>) {
      const parsed = annotationRefSchema.parse({
        ...baseRef,
        kind,
        source: { ...baseRef.source, type: ANNOTATION_KIND_SOURCE[kind] }
      });
      expect(parsed.kind).toBe(kind);
    }
    expect(Object.keys(ANNOTATION_KIND_SOURCE)).toHaveLength(7);
  });

  it('三种锚点：paragraph / range（end>=start）/ chapter', () => {
    expect(
      annotationAnchorSchema.parse({ type: 'paragraph', pid: id(), excerpt: '' }).type
    ).toBe('paragraph');

    const range = annotationAnchorSchema.parse({
      type: 'range',
      offsetBase: 'paragraph',
      start_pid: id(),
      start: 12,
      end: 24,
      version: 7
    });
    expect(range.type).toBe('range');
    expect(
      annotationAnchorSchema.safeParse({
        type: 'range',
        offsetBase: 'doc',
        start: 24,
        end: 12,
        version: 7
      }).success
    ).toBe(false);
    expect(annotationAnchorSchema.parse({ type: 'chapter' }).type).toBe('chapter');
  });

  it('读模型截断：quote/before/after 超过 120 字拒绝', () => {
    expect(
      annotationAnchorSchema.safeParse({
        type: 'range',
        offsetBase: 'doc',
        start: 0,
        end: 10,
        quote: '字'.repeat(ANNOTATION_QUOTE_MAX + 1),
        version: 1
      }).success
    ).toBe(false);
    expect(ANNOTATION_QUOTE_MAX).toBe(120);
  });

  it('聚合响应：partial/truncated + warnings，单章上限 1000 条', () => {
    const response = chapterAnnotationsResponseSchema.parse({
      chapter_id: id(),
      chapter_version: 7,
      partial: true,
      truncated: false,
      warnings: ['plot 适配器未接入'],
      annotations: [baseRef]
    });
    expect(response.partial).toBe(true);
    expect(response.warnings).toEqual(['plot 适配器未接入']);
    expect(CHAPTER_ANNOTATIONS_MAX).toBe(1000);
    expect(
      chapterAnnotationsResponseSchema.safeParse({
        chapter_id: id(),
        chapter_version: 1,
        partial: false,
        truncated: false,
        annotations: new Array(CHAPTER_ANNOTATIONS_MAX + 1).fill(baseRef)
      }).success
    ).toBe(false);
  });

  it('聚合 query：kinds/state 逗号串与 includeResolved 兼容字符串布尔', () => {
    expect(
      chapterAnnotationsQuerySchema.parse({ kinds: 'comment,character_mark', includeResolved: 'false' }).kinds
    ).toBe('comment,character_mark');
    expect(chapterAnnotationsQuerySchema.parse({ includeResolved: true }).includeResolved).toBe(true);
  });

  it('未知 kind/state 拒绝，避免前端误读新类型', () => {
    expect(annotationRefSchema.safeParse({ ...baseRef, kind: 'unknown' }).success).toBe(false);
    expect(annotationRefSchema.safeParse({ ...baseRef, state: 'resolved' }).success).toBe(false);
  });
});
