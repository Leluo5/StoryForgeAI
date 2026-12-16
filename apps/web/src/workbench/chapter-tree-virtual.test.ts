import { describe, expect, it } from 'vitest';
import type { TreeResponse } from '@storyforge/contracts';
import {
  CHAPTER_TREE_ROW_HEIGHT,
  buildChapterTreeRows,
  chapterTreeWindow
} from './chapter-tree-virtual';

const workId = crypto.randomUUID();
const volumeA = crypto.randomUUID();
const volumeB = crypto.randomUUID();

function chapter(id: string, volumeId: string, position: number, words = 0) {
  return {
    id,
    work_id: workId,
    volume_id: volumeId,
    title: `章 ${position}`,
    position,
    version: 0,
    content_hash: 'a'.repeat(64),
    word_count: words
  };
}

const tree: TreeResponse = {
  work: {
    id: workId,
    author_id: crypto.randomUUID(),
    title: '千章作品',
    description: '',
    status: 'active',
    is_public: true,
    access_code: '',
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  },
  volumes: [
    { id: volumeB, work_id: workId, title: '第二卷', position: 1 },
    { id: volumeA, work_id: workId, title: '第一卷', position: 0 }
  ],
  chapters: [
    chapter(crypto.randomUUID(), volumeB, 0, 20),
    chapter(crypto.randomUUID(), volumeA, 1, 15),
    chapter(crypto.randomUUID(), volumeA, 0, 10)
  ]
};

describe('buildChapterTreeRows', () => {
  it('按 position 排序卷与章节并汇总卷字数', () => {
    const rows = buildChapterTreeRows(tree, new Set([volumeA, volumeB]));
    expect(rows.map((row) => row.key.slice(0, 2))).toEqual(['v:', 'c:', 'c:', 'v:', 'c:']);
    expect(rows[0]?.volume.id).toBe(volumeA);
    expect(rows[0]?.volumeWords).toBe(25);
    expect(rows[1]?.chapter?.position).toBe(0);
    expect(rows[2]?.chapter?.position).toBe(1);
    expect(rows[3]?.volume.id).toBe(volumeB);
  });

  it('折叠卷只保留卷行，展开状态只影响该卷章节', () => {
    const rows = buildChapterTreeRows(tree, new Set([volumeB]));
    expect(rows.map((row) => row.kind)).toEqual(['volume', 'volume', 'chapter']);
    expect(rows[1]?.volume.id).toBe(volumeB);
  });

  it('1,000 章扁平化行数为 1,010（10 卷）且顺序稳定', () => {
    const volumes = Array.from({ length: 10 }, (_, index) => ({
      id: crypto.randomUUID(),
      work_id: workId,
      title: `第${index + 1}卷`,
      position: index
    }));
    const chapters = volumes.flatMap((volume) =>
      Array.from({ length: 100 }, (_, index) => chapter(crypto.randomUUID(), volume.id, index))
    );
    const rows = buildChapterTreeRows(
      { ...tree, volumes, chapters },
      new Set(volumes.map((volume) => volume.id))
    );
    expect(rows.length).toBe(1010);
    expect(rows[0]?.kind).toBe('volume');
    expect(rows[1]?.kind).toBe('chapter');
    expect(rows[909]?.kind).toBe('volume');
  });
});

describe('chapterTreeWindow', () => {
  it('空列表返回零高度', () => {
    expect(chapterTreeWindow(0, 0, 640)).toEqual({ start: 0, end: 0, paddingTop: 0, paddingBottom: 0, totalHeight: 0 });
  });

  it('列表小于视口时全量渲染', () => {
    const window = chapterTreeWindow(10, 0, 640);
    expect(window.start).toBe(0);
    expect(window.end).toBe(10);
    expect(window.paddingBottom).toBe(0);
    expect(window.totalHeight).toBe(10 * CHAPTER_TREE_ROW_HEIGHT);
  });

  it('滚动到中部只渲染视口 ± overscan', () => {
    const window = chapterTreeWindow(1010, 500 * CHAPTER_TREE_ROW_HEIGHT, 640, CHAPTER_TREE_ROW_HEIGHT, 10);
    expect(window.start).toBe(490);
    expect(window.end).toBe(530);
    expect(window.paddingTop).toBe(490 * CHAPTER_TREE_ROW_HEIGHT);
    expect(window.paddingBottom).toBe((1010 - window.end) * CHAPTER_TREE_ROW_HEIGHT);
  });

  it('滚动到底部不越界', () => {
    const window = chapterTreeWindow(1010, 9999 * CHAPTER_TREE_ROW_HEIGHT, 640);
    expect(window.end).toBe(1010);
    expect(window.paddingBottom).toBe(0);
  });
});
