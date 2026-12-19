import { describe, expect, it } from 'vitest';
import { parseDocument, applyOperations } from '@storyforge/editor-schema';
import { DEFAULT_FIND_OPTIONS } from '../../editor/find/find-model';
import {
  applyReplacementToDocument,
  buildChapterReplacement,
  buildWorkReplacePreview,
  WORK_REPLACE_MAX_CHAPTERS
} from './work-replace-model';

const document = parseDocument({
  type: 'doc',
  content: [
    { type: 'paragraph', attrs: { pid: '11111111-1111-4111-8111-111111111111' }, content: [{ type: 'text', text: '林墨走进客栈，林墨抬头。' }] },
    { type: 'paragraph', attrs: { pid: '22222222-2222-4222-8222-222222222222' }, content: [{ type: 'text', text: '苏晚没有出现。' }] }
  ]
}).toJSON();

describe('work replace model (W4 6g)', () => {
  it('builds a literal replacement with operations that apply cleanly', () => {
    const result = buildChapterReplacement({
      chapterId: 'c1', title: '第一章', version: 3, document,
      query: '林墨', options: DEFAULT_FIND_OPTIONS, replacement: '苏晚'
    });
    expect(result?.matches).toHaveLength(2);
    expect(result?.snippets).toHaveLength(2);
    expect(result?.operations.length).toBeGreaterThan(0);
    const applied = applyOperations(document, result!.operations);
    expect(JSON.stringify(applied)).toContain('苏晚走进客栈');
    expect(JSON.stringify(applied)).not.toContain('林墨');
  });

  it('returns null for a chapter without matches', () => {
    const result = buildChapterReplacement({
      chapterId: 'c1', title: '第一章', version: 1, document,
      query: '不存在', options: DEFAULT_FIND_OPTIONS, replacement: 'x'
    });
    expect(result).toBeNull();
  });

  it('preserves marks at the match start', () => {
    const marked = parseDocument({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', marks: [{ type: 'strong' }], text: '林墨' }] }]
    });
    const next = applyReplacementToDocument(marked, [{ from: 1, to: 3, text: '林墨', pid: null }], '苏晚');
    expect(next.firstChild?.firstChild?.marks.map((mark) => mark.type.name)).toContain('strong');
  });

  it('aggregates preview totals and enforces the 200-chapter budget at the dialog layer', () => {
    const preview = buildWorkReplacePreview(
      [
        { chapterId: 'c1', title: '第一章', version: 1, document },
        { chapterId: 'c2', title: '第二章', version: 1, document }
      ],
      '林墨',
      DEFAULT_FIND_OPTIONS,
      '苏晚'
    );
    expect(preview.affectedChapters).toBe(2);
    expect(preview.totalMatches).toBe(4);
    expect(WORK_REPLACE_MAX_CHAPTERS).toBe(200);
  });
});
