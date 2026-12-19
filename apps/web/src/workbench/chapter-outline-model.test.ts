import { describe, expect, it } from 'vitest';
import { parseDocument } from '@storyforge/editor-schema';
import {
  currentOutlineItemId,
  findOutlineItem,
  OUTLINE_WARN_THRESHOLD,
  parseChapterOutline
} from './chapter-outline-model';

const doc = parseDocument({
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 2, pid: '11111111-1111-4111-8111-111111111111' }, content: [{ type: 'text', text: '一、雨夜' }] },
    { type: 'paragraph', attrs: { pid: '22222222-2222-4222-8222-222222222222' }, content: [{ type: 'text', text: '巷口的灯熄了。' }] },
    { type: 'paragraph', attrs: { pid: '33333333-3333-4333-8333-333333333333' }, content: [{ type: 'text', text: '※' }] },
    { type: 'paragraph', attrs: { pid: '44444444-4444-4444-8444-444444444444' }, content: [{ type: 'text', text: '客栈里人声鼎沸。' }] },
    { type: 'heading', attrs: { level: 3, pid: '55555555-5555-4555-8555-555555555555' }, content: [{ type: 'text', text: '旧信' }] },
    { type: 'paragraph', attrs: { pid: '66666666-6666-4666-8666-666666666666' }, content: [{ type: 'text', text: '* * *' }] }
  ]
});

describe('parseChapterOutline', () => {
  it('recognizes headings and standalone scene separators with summaries', () => {
    const result = parseChapterOutline(doc);
    expect(result.items.map((item) => item.kind)).toEqual(['heading', 'scene', 'heading', 'scene']);
    expect(result.items[0]).toMatchObject({ level: 2, title: '一、雨夜' });
    expect(result.items[1]).toMatchObject({ level: 0, sceneIndex: 1, title: '场景 1 · 客栈里人声鼎沸。' });
    expect(result.items[2]).toMatchObject({ level: 3, title: '旧信' });
    // 末尾分隔符：摘要取上一段末尾，并标注结尾
    expect(result.items[3]).toMatchObject({ sceneIndex: 2, ending: true });
    expect(result.items[3]?.summary).toContain('旧信');
    expect(result.sceneCount).toBe(2);
  });

  it('does not treat inline separators or blank paragraphs as scenes by default', () => {
    const inline = parseDocument({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '这里有一个 ※ 但不是整段' }] },
        { type: 'paragraph' },
        { type: 'paragraph' }
      ]
    });
    expect(parseChapterOutline(inline).items).toHaveLength(0);
  });

  it('supports loose two-blank-paragraph scenes when enabled', () => {
    const loose = parseDocument({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '开场' }] },
        { type: 'paragraph' },
        { type: 'paragraph' },
        { type: 'paragraph', content: [{ type: 'text', text: '第二个场景开始' }] }
      ]
    });
    const result = parseChapterOutline(loose, { looseEmptyParagraphs: true });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ kind: 'loose', sceneIndex: 1 });
  });

  it('warns when the chapter has too many outline items', () => {
    const many = parseDocument({
      type: 'doc',
      content: Array.from({ length: OUTLINE_WARN_THRESHOLD + 1 }, (_, index) => ({
        type: 'heading',
        attrs: { level: 2, pid: `${String(index).padStart(8, '0')}-1111-4111-8111-111111111111` },
        content: [{ type: 'text', text: `标题 ${index}` }]
      }))
    });
    const result = parseChapterOutline(many);
    expect(result.tooMany).toBe(true);
  });
});

describe('currentOutlineItemId / findOutlineItem', () => {
  it('locates the nearest preceding item and falls back to the first item', () => {
    const result = parseChapterOutline(doc);
    const scene = result.items[1]!;
    expect(currentOutlineItemId(result.items, scene.pos + 3)).toBe(scene.id);
    expect(currentOutlineItemId(result.items, 0)).toBeUndefined();
    expect(findOutlineItem(result.items, { pid: scene.pid })?.id).toBe(scene.id);
    expect(findOutlineItem(result.items, { pid: 'missing', pos: scene.pos })?.id).toBe(scene.id);
  });
});
