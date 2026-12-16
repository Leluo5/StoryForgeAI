import { describe, expect, it } from 'vitest';
import type { ProseMirrorNode } from '@storyforge/contracts';
import { mergeChapterDocuments, orderChapters, planRename, type OrderedChapter } from './chapter-batch';

function chapter(id: string, volume: string, position: number, volumePosition = 0): OrderedChapter {
  return { id, title: id, volume_id: volume, position, volume_position: volumePosition };
}
function paragraph(pid: string, text: string): ProseMirrorNode {
  return { type: 'paragraph', attrs: { pid }, content: [{ type: 'text', text }] };
}
function doc(...paragraphs: ProseMirrorNode[]): ProseMirrorNode {
  return { type: 'doc', content: paragraphs };
}

describe('chapter batch helpers (W21 T05)', () => {
  it('orders by volume then chapter position', () => {
    const ordered = orderChapters([
      chapter('b', 'v2', 0, 1),
      chapter('a', 'v1', 1, 0),
      chapter('c', 'v1', 0, 0)
    ]);
    expect(ordered.map((item) => item.id)).toEqual(['c', 'a', 'b']);
  });

  it('plans continuous 第 N 章 titles and previews five', () => {
    const chapters = Array.from({ length: 8 }, (_, index) => chapter(`c${index}`, 'v1', index));
    const plan = planRename(chapters, 3);
    expect(plan.titles.get('c0')).toBe('第 3 章');
    expect(plan.titles.get('c7')).toBe('第 10 章');
    expect(plan.preview).toHaveLength(5);
    expect(plan.preview[0]).toEqual({ id: 'c0', title: '第 3 章' });
  });

  it('merges documents in order and regenerates duplicate pids', () => {
    const result = mergeChapterDocuments([
      doc(paragraph('p1', '甲'), paragraph('p2', '乙')),
      doc(paragraph('p1', '丙'), paragraph('p3', '丁'))
    ], () => 'generated');
    expect(result.document.content?.map((node) => node.content?.[0]?.text)).toEqual(['甲', '乙', '丙', '丁']);
    expect(result.duplicatePids).toEqual(['p1']);
    const pids = result.document.content?.map((node) => node.attrs?.pid);
    expect(pids).toEqual(['p1', 'p2', 'generated', 'p3']);
  });

  it('merges a single document without duplicates and handles empty input', () => {
    const single = mergeChapterDocuments([doc(paragraph('p1', '甲'))]);
    expect(single.duplicatePids).toEqual([]);
    expect(mergeChapterDocuments([]).document).toEqual({ type: 'doc', content: [] });
  });
});
