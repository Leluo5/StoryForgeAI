import { describe, expect, it } from 'vitest';
import type { ChapterNavigationItem, TreeResponse } from '@storyforge/contracts';
import {
  chapterBadges,
  clearRecentChapters,
  filterTreeByTitle,
  findJumpTarget,
  pushRecentChapter,
  readRecentChapters,
  splitBadges,
  stageLabel
} from './chapter-navigation-model';

const workId = crypto.randomUUID();
const volumeId = crypto.randomUUID();

function navItem(overrides: Partial<ChapterNavigationItem> = {}): ChapterNavigationItem {
  return {
    id: crypto.randomUUID(),
    volume_id: volumeId,
    title: '第一章',
    position: 0,
    stage: 'draft',
    word_count: 500,
    word_target: 1000,
    pending: { revisions: 0, todos: 0, comments: 0 },
    last_edited_at: null,
    ...overrides
  };
}

const tree: TreeResponse = {
  work: {
    id: workId, author_id: crypto.randomUUID(), title: '作品', description: '', status: 'active',
    is_public: true, access_code: '', created_at: new Date().toISOString(), updated_at: new Date().toISOString()
  },
  volumes: [
    { id: volumeId, work_id: workId, title: '第一卷', position: 0 },
    { id: 'empty-volume', work_id: workId, title: '空卷', position: 1 }
  ],
  chapters: [
    { id: 'c1', work_id: workId, volume_id: volumeId, title: '雨夜', position: 0, version: 0, content_hash: 'a'.repeat(64) },
    { id: 'c2', work_id: workId, volume_id: volumeId, title: '清晨', position: 1, version: 0, content_hash: 'a'.repeat(64) }
  ]
};

describe('chapter navigation model (W21)', () => {
  it('orders badges by revision > todo/comment > words and caps the row at two', () => {
    const badges = chapterBadges(navItem({
      pending: { revisions: 2, todos: 1, comments: 3 },
      word_target: 1000
    }));
    expect(badges.map((badge) => badge.key)).toEqual(['revisions', 'todos', 'comments', 'words']);
    expect(splitBadges(badges).visible).toHaveLength(2);
    expect(splitBadges(badges).overflow).toHaveLength(2);
    expect(badges[3]?.label).toBe('50%');
  });

  it('omits the word badge when the target is zero and labels stages', () => {
    expect(chapterBadges(navItem({ word_target: 0 }))).toEqual([]);
    expect(stageLabel('pending_publish')).toBe('待发布');
  });

  it('filters the loaded tree by title and hides empty volumes', () => {
    const filtered = filterTreeByTitle(tree, '雨');
    expect(filtered.chapters.map((chapter) => chapter.id)).toEqual(['c1']);
    expect(filtered.volumes.map((volume) => volume.id)).toEqual([volumeId]);
    expect(filterTreeByTitle(tree, '  ')).toBe(tree);
  });

  it('jumps by 1-based sequence number or title', () => {
    expect(findJumpTarget(tree, '2')).toBe('c2');
    expect(findJumpTarget(tree, '清晨')).toBe('c2');
    expect(findJumpTarget(tree, '清')).toBe('c2');
    expect(findJumpTarget(tree, '99')).toBeNull();
    expect(findJumpTarget(tree, '')).toBeNull();
  });

  it('keeps the last five recent chapters, deduplicated and clearable', () => {
    const memory = new Map<string, string>();
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => { memory.set(key, value); },
      removeItem: (key: string) => { memory.delete(key); }
    };
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) pushRecentChapter(id, storage);
    expect(readRecentChapters(storage)).toEqual(['f', 'e', 'd', 'c', 'b']);
    expect(pushRecentChapter('c', storage)).toEqual(['c', 'f', 'e', 'd', 'b']);
    clearRecentChapters(storage);
    expect(readRecentChapters(storage)).toEqual([]);
  });
});
