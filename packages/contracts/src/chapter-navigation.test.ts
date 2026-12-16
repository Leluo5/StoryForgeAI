import { describe, expect, it } from 'vitest';
import {
  CHAPTER_NAV_BADGE_KINDS,
  CHAPTER_NAV_STAGES,
  NAV_BADGE_MAX,
  chapterNavVolumeNodeSchema,
  chapterNavigationResponseSchema
} from './chapter-navigation';

const uuid = () => crypto.randomUUID();

function chapterNode(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    title: '第一章 雨夜',
    type: 'chapter',
    stage: 'draft',
    wordCount: 1200,
    wordTarget: 3000,
    pending: { revisions: 1, todos: 0, comments: 2 },
    lastEditedAt: '2026-12-17T08:00:00.000Z',
    ...overrides
  };
}

function volumeNode(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    title: '第一卷',
    type: 'volume',
    stage: null,
    wordCount: 1200,
    wordTarget: 0,
    pending: { revisions: 1, todos: 0, comments: 2 },
    lastEditedAt: '2026-12-17T08:00:00.000Z',
    chapters: [chapterNode()],
    ...overrides
  };
}

describe('chapter-navigation contracts', () => {
  it('卷/章两级响应通过 strict schema', () => {
    const response = { work_id: uuid(), volumes: [volumeNode()] };
    expect(chapterNavigationResponseSchema.parse(response)).toBeTruthy();
  });

  it('阶段四态与徽标常量与设计口径一致', () => {
    expect(CHAPTER_NAV_STAGES).toEqual(['draft', 'revising', 'pending_publish', 'published']);
    expect(NAV_BADGE_MAX).toBe(2);
    // 优先级顺序：修订 > 待办/评论 > 字数 > 阶段
    expect(CHAPTER_NAV_BADGE_KINDS[0]).toBe('revisions');
    expect(CHAPTER_NAV_BADGE_KINDS.at(-1)).toBe('stage');
  });

  it('卷节点 stage 固定为 null，最后编辑可为 null', () => {
    expect(chapterNavVolumeNodeSchema.parse(volumeNode({ chapters: [], lastEditedAt: null }))).toBeTruthy();
    expect(chapterNavVolumeNodeSchema.safeParse(volumeNode({ stage: 'draft' })).success).toBe(false);
  });

  it('非法阶段被拒绝', () => {
    for (const invalid of ['publishing', '', 1]) {
      expect(chapterNavVolumeNodeSchema.safeParse(
        volumeNode({ chapters: [chapterNode({ stage: invalid })] })
      ).success).toBe(false);
    }
  });

  it('计数与字数为非负整数，缺字段或负值被拒绝', () => {
    expect(chapterNavVolumeNodeSchema.safeParse(
      volumeNode({ chapters: [chapterNode({ pending: { revisions: -1, todos: 0, comments: 0 } })] })
    ).success).toBe(false);
    expect(chapterNavVolumeNodeSchema.safeParse(
      volumeNode({ chapters: [chapterNode({ wordCount: 1.5 })] })
    ).success).toBe(false);
    expect(chapterNavVolumeNodeSchema.safeParse(
      volumeNode({ chapters: [chapterNode({ pending: { revisions: 1 } })] })
    ).success).toBe(false);
  });

  it('未声明的额外字段被拒绝（strict）', () => {
    expect(chapterNavigationResponseSchema.safeParse({
      work_id: uuid(),
      volumes: [volumeNode({ document: { type: 'doc' } })]
    }).success).toBe(false);
  });
});
