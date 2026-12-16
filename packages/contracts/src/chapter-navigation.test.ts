import { describe, expect, it } from 'vitest';
import {
  CHAPTER_NAV_BADGE_KINDS,
  CHAPTER_NAV_BATCH_ACTIONS,
  CHAPTER_NAV_STAGES,
  NAV_BADGE_MAX,
  NAV_BATCH_MAX_IDS,
  NAV_SEARCH_GROUP_DEFAULT,
  NAV_SEARCH_LIMIT,
  NAV_WORD_TARGET_MAX,
  chapterNavBatchRequestSchema,
  chapterNavBatchResponseSchema,
  chapterNavSearchQuerySchema,
  chapterNavSearchResponseSchema,
  chapterNavStageRequestSchema,
  chapterNavStageResponseSchema,
  chapterNavVolumeNodeSchema,
  chapterNavWordTargetRequestSchema,
  chapterNavWordTargetResponseSchema,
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

describe('chapter-navigation batch contracts', () => {
  const ids = () => [uuid(), uuid()];

  it('四类动作的合法请求均通过', () => {
    const requests = [
      { action: 'move_to_volume', ids: ids(), payload: { volume_id: uuid() } },
      { action: 'rename_sequential', ids: ids(), payload: { start: 3 } },
      { action: 'split_volume', ids: ids(), payload: { title: '第二卷' } },
      { action: 'merge_chapters', ids: ids() }
    ];
    for (const request of requests) {
      expect(chapterNavBatchRequestSchema.safeParse(request).success).toBe(true);
    }
    expect(CHAPTER_NAV_BATCH_ACTIONS).toHaveLength(4);
    expect(NAV_BATCH_MAX_IDS).toBe(200);
  });

  it('ids 空、重复、超过 200 被拒绝', () => {
    expect(chapterNavBatchRequestSchema.safeParse({ action: 'merge_chapters', ids: [] }).success).toBe(false);
    const repeated = uuid();
    expect(chapterNavBatchRequestSchema.safeParse({ action: 'merge_chapters', ids: [repeated, repeated] }).success)
      .toBe(false);
    const tooMany = Array.from({ length: NAV_BATCH_MAX_IDS + 1 }, () => uuid());
    expect(chapterNavBatchRequestSchema.safeParse({ action: 'merge_chapters', ids: tooMany }).success).toBe(false);
  });

  it('move_to_volume 缺目标卷或携带未知字段被拒绝', () => {
    expect(chapterNavBatchRequestSchema.safeParse({ action: 'move_to_volume', ids: ids() }).success).toBe(false);
    expect(chapterNavBatchRequestSchema.safeParse({
      action: 'move_to_volume',
      ids: ids(),
      payload: { volume_id: uuid(), force: true }
    }).success).toBe(false);
  });

  it('未知动作与非法 start 被拒绝', () => {
    expect(chapterNavBatchRequestSchema.safeParse({ action: 'delete_all', ids: ids() }).success).toBe(false);
    expect(chapterNavBatchRequestSchema.safeParse({ action: 'rename_sequential', ids: ids(), payload: { start: 0 } }).success)
      .toBe(false);
  });

  it('响应形状：updated + failed + result，失败项必须带原因', () => {
    const chapterId = uuid();
    expect(chapterNavBatchResponseSchema.parse({
      updated: [chapterId],
      failed: [],
      result: { chapter_id: chapterId, invalidated_anchors: 2 }
    })).toBeTruthy();
    expect(chapterNavBatchResponseSchema.safeParse({
      updated: [],
      failed: [{ id: chapterId, reason: '' }],
      result: null
    }).success).toBe(false);
    expect(chapterNavBatchResponseSchema.safeParse({ updated: [], failed: [] }).success).toBe(false);
  });
});

describe('chapter-navigation search contracts', () => {
  it('q 必填且 1–100 字，limit 强制转数字并封顶 50', () => {
    expect(chapterNavSearchQuerySchema.parse({ q: '雨夜' })).toEqual({ q: '雨夜' });
    expect(chapterNavSearchQuerySchema.parse({ q: '雨夜', limit: '20' })).toEqual({ q: '雨夜', limit: 20 });
    expect(chapterNavSearchQuerySchema.safeParse({ q: '' }).success).toBe(false);
    expect(chapterNavSearchQuerySchema.safeParse({ q: '   ' }).success).toBe(false);
    expect(chapterNavSearchQuerySchema.safeParse({ q: '雨'.repeat(101) }).success).toBe(false);
    expect(chapterNavSearchQuerySchema.safeParse({ q: '雨夜', limit: 0 }).success).toBe(false);
    expect(chapterNavSearchQuerySchema.safeParse({ q: '雨夜', limit: NAV_SEARCH_LIMIT + 1 }).success).toBe(false);
    expect(NAV_SEARCH_LIMIT).toBe(50);
    expect(NAV_SEARCH_GROUP_DEFAULT).toBe(10);
  });

  it('未知查询参数被拒绝（strict）', () => {
    expect(chapterNavSearchQuerySchema.safeParse({ q: '雨夜', page: 2 }).success).toBe(false);
  });

  it('响应按标题/正文两组返回，命中项字段齐全且 offset 非负', () => {
    const hit = { id: uuid(), title: '第一章 雨夜', snippet: '…推门走进雨夜…', offset: 42 };
    expect(chapterNavSearchResponseSchema.parse({ query: '雨夜', titles: [hit], body: [hit] })).toBeTruthy();
    expect(chapterNavSearchResponseSchema.safeParse({ query: '雨夜', titles: [], body: [{ ...hit, offset: -1 }] })
      .success).toBe(false);
    expect(chapterNavSearchResponseSchema.safeParse({ query: '雨夜', titles: [] }).success).toBe(false);
  });

  it('无结果时两组为空数组也合法（不报错）', () => {
    expect(chapterNavSearchResponseSchema.parse({ query: '不存在的词', titles: [], body: [] })).toBeTruthy();
  });
});

describe('chapter-navigation word target contracts', () => {
  it('目标写入接受 0 与上限值，拒绝负数、小数与超上限', () => {
    expect(chapterNavWordTargetRequestSchema.parse({ word_target: 0 })).toEqual({ word_target: 0 });
    expect(chapterNavWordTargetRequestSchema.parse({ word_target: NAV_WORD_TARGET_MAX }))
      .toEqual({ word_target: NAV_WORD_TARGET_MAX });
    for (const invalid of [-1, 1.5, NAV_WORD_TARGET_MAX + 1, '3000']) {
      expect(chapterNavWordTargetRequestSchema.safeParse({ word_target: invalid }).success).toBe(false);
    }
    expect(chapterNavWordTargetRequestSchema.safeParse({}).success).toBe(false);
    expect(chapterNavWordTargetRequestSchema.safeParse({ word_target: 0, title: '越权字段' }).success).toBe(false);
  });

  it('目标写入响应返回 id 与目标值', () => {
    const id = uuid();
    expect(chapterNavWordTargetResponseSchema.parse({ id, word_target: 3000 })).toBeTruthy();
    expect(chapterNavWordTargetResponseSchema.safeParse({ id, word_target: -1 }).success).toBe(false);
  });
});

describe('chapter-navigation stage contracts', () => {
  it('四态阶段均可写入，响应回显同一阶段', () => {
    for (const stage of CHAPTER_NAV_STAGES) {
      expect(chapterNavStageRequestSchema.parse({ stage })).toEqual({ stage });
      expect(chapterNavStageResponseSchema.parse({ id: uuid(), stage })).toEqual({ id: expect.any(String), stage });
    }
  });

  it('非法阶段、缺字段与额外字段被拒绝', () => {
    for (const invalid of ['publishing', 'published_at', '', 1, null]) {
      expect(chapterNavStageRequestSchema.safeParse({ stage: invalid }).success).toBe(false);
    }
    expect(chapterNavStageRequestSchema.safeParse({}).success).toBe(false);
    expect(chapterNavStageRequestSchema.safeParse({ stage: 'draft', title: '越权字段' }).success).toBe(false);
  });

  it('阶段与发布态分列：契约只暴露 stage，不混入发布态字段', () => {
    const parsed = chapterNavStageResponseSchema.parse({ id: uuid(), stage: 'published' });
    expect(Object.keys(parsed).sort()).toEqual(['id', 'stage']);
  });
});
