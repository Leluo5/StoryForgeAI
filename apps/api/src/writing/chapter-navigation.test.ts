import { describe, expect, it } from 'vitest';
import { buildWorkNavigation, pendingBadgeCount, type NavigationChapterRow } from './chapter-navigation';

function chapter(index: number, overrides: Partial<NavigationChapterRow> = {}): NavigationChapterRow {
  return {
    id: `chapter-${index}`,
    volume_id: 'volume-1',
    title: `第 ${index} 章`,
    position: index,
    stage: 'draft',
    word_count: 1000,
    word_target: 0,
    pending: { revisions: 0, todos: 0, comments: 0 },
    last_edited_at: new Date('2026-12-17T00:00:00.000Z'),
    ...overrides
  };
}

describe('buildWorkNavigation (W21 T01)', () => {
  it('groups chapters by volume and sums words/targets', () => {
    const result = buildWorkNavigation('work-1', [
      { id: 'volume-1', title: '第一卷', position: 0, word_target: 2000 },
      { id: 'volume-2', title: '第二卷', position: 1, word_target: 500 }
    ], [
      chapter(0),
      chapter(1, { word_target: 2000, stage: 'revising' }),
      chapter(2, { volume_id: 'volume-2', word_count: 500 })
    ]);
    expect(result.volumes[0]?.chapter_count).toBe(2);
    expect(result.volumes[0]?.word_count).toBe(2000);
    expect(result.volumes[0]?.word_target).toBe(2000);
    expect(result.volumes[1]?.word_count).toBe(500);
    expect(result.totals).toEqual({ chapter_count: 3, word_count: 2500, word_target: 2500 });
    expect(result.volumes[0]?.chapters[1]?.last_edited_at).toBe('2026-12-17T00:00:00.000Z');
  });

  it('keeps volume order and omits chapters of unknown volumes', () => {
    const result = buildWorkNavigation('work-1', [{ id: 'volume-1', title: '第一卷', position: 0, word_target: 0 }], [
      chapter(0, { volume_id: 'missing' })
    ]);
    expect(result.volumes).toHaveLength(1);
    expect(result.volumes[0]?.chapter_count).toBe(0);
    expect(result.totals.chapter_count).toBe(1);
  });

  it('assembles 1,000 chapters well under the 300ms budget', () => {
    const chapters = Array.from({ length: 1000 }, (_, index) =>
      chapter(index, {
        volume_id: `volume-${Math.floor(index / 100)}`,
        pending: { revisions: index % 3, todos: index % 2, comments: 1 }
      })
    );
    const volumes = Array.from({ length: 10 }, (_, index) => ({
      id: `volume-${index}`,
      title: `第 ${index + 1} 卷`,
      position: index,
      word_target: 0
    }));
    const started = performance.now();
    for (let round = 0; round < 50; round += 1) {
      const result = buildWorkNavigation('work-1', volumes, chapters);
      expect(result.totals.chapter_count).toBe(1000);
    }
    const elapsed = performance.now() - started;
    expect(elapsed / 50).toBeLessThan(5);
    expect(pendingBadgeCount(chapters[0]!.pending)).toBe(1);
  });
});
