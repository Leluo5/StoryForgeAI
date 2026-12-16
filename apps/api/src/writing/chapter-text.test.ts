import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ProseMirrorNode } from '@storyforge/contracts';
import {
  buildSnippet,
  escapeLikePattern,
  extractPlainText,
  findParagraphHit,
  listParagraphs,
  normalizePlainText
} from './chapter-text';

function paragraph(text: string, pid = randomUUID()): ProseMirrorNode {
  return { type: 'paragraph', attrs: { pid }, content: [{ type: 'text', text }] };
}
function doc(...paragraphs: ProseMirrorNode[]): ProseMirrorNode {
  return { type: 'doc', content: paragraphs };
}

describe('chapter text helpers (W21)', () => {
  it('extracts paragraph text without inserting separators inside a paragraph', () => {
    const node = doc(
      { type: 'paragraph', attrs: { pid: 'p1' }, content: [{ type: 'text', text: ' hello ' }, { type: 'text', text: 'world ' }] },
      paragraph('第二段')
    );
    expect(extractPlainText(node)).toBe(' hello world\n第二段');
    expect(normalizePlainText(extractPlainText(node))).toBe('hello world\n第二段');
  });

  it('lists paragraphs with pids and finds the first case-insensitive hit', () => {
    const paragraphs = listParagraphs(doc(paragraph('主角遇见了线人'), paragraph('线人离开')));
    expect(paragraphs).toHaveLength(2);
    const hit = findParagraphHit(paragraphs, '线人');
    expect(hit?.paragraph_pid).toBe(paragraphs[0]!.pid);
    expect(hit?.offset).toBe(5);
    expect(hit?.snippet).toContain('线人');
    expect(findParagraphHit(paragraphs, '不存在')).toBeNull();
  });

  it('builds bounded snippets with ellipsis', () => {
    const text = 'a'.repeat(60) + '命中' + 'b'.repeat(60);
    const snippet = buildSnippet(text, 60, 2);
    expect(snippet.startsWith('…')).toBe(true);
    expect(snippet.endsWith('…')).toBe(true);
    expect(snippet).toContain('命中');
  });

  it('escapes LIKE wildcards', () => {
    expect(escapeLikePattern('100%_a\\b')).toBe('100\\%\\_a\\\\b');
  });

  it('locates a hit in 1,000 paragraphs well under the search budget', () => {
    const paragraphs = Array.from({ length: 1000 }, (_, index) => ({
      pid: `p-${index}`,
      text: `第 ${index} 段普通正文内容`
    }));
    paragraphs[999] = { pid: 'p-999', text: '最后一段出现线人' };
    const started = performance.now();
    for (let round = 0; round < 200; round += 1) {
      expect(findParagraphHit(paragraphs, '线人')?.paragraph_pid).toBe('p-999');
    }
    expect((performance.now() - started) / 200).toBeLessThan(5);
  });
});
