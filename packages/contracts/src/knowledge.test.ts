import { describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_BATCH_MAX,
  KNOWLEDGE_ENTRY_TYPES,
  knowledgeBatchDeleteRequestSchema,
  knowledgeBatchExportRequestSchema,
  knowledgeBatchFlagsRequestSchema,
  knowledgeBatchTagsRequestSchema,
  knowledgeEntryTagsPatchRequestSchema,
  knowledgeDetectTypeResponseSchema,
  knowledgeEntryCreateRequestSchema,
  knowledgeEntryDetailSchema,
  knowledgeEntryPatchRequestSchema,
  knowledgeEntryPreviewSchema,
  knowledgeEntrySummarySchema,
  knowledgeEntryTypeSchema,
  knowledgeRefSchema,
  knowledgeMergeSuggestionListQuerySchema,
  knowledgeMergeSuggestionListResponseSchema,
  knowledgeMergeSuggestionScanRequestSchema,
  knowledgeMergeSuggestionSchema,
  knowledgeOriginSchema,
  knowledgeSearchQuerySchema,
  knowledgeStructuredResponseSchema,
  knowledgeStructuredSchema,
  knowledgeTypeConfidenceSchema,
  knowledgeTypeSourceSchema
} from './knowledge';

// R02：响应体只读宽类型分支（存量降级，06-设计更新 §3.4）
// 构造一个「旧一代结构化结构」样本：含旧字段 sections/method/plot_summary/completion 至少两类。
const legacyStructured = {
  entry_type: 'article',
  sections: [{ heading: '一、背景', content: '旧字段 sections' }],
  method: '文献综述',
  plot_summary: '旧字段 plot_summary',
  completion: 0.6,
  key_points: ['a', 'b', 'c']
};

// R01：11 类契约扩展（06-设计更新 §2.1 / §3 / §4 / §5.4）
describe('knowledge contracts', () => {
  it('entry_type 覆盖 11 类且顺序与 06-设计更新 §2.1 一致', () => {
    expect(KNOWLEDGE_ENTRY_TYPES).toEqual([
      'article',
      'paper',
      'novel',
      'inspiration',
      'setting',
      'character',
      'plot_template',
      'reference_work',
      'technique',
      'reader_feedback',
      'timeline'
    ]);
    for (const type of KNOWLEDGE_ENTRY_TYPES) {
      expect(knowledgeEntryTypeSchema.parse(type)).toBe(type);
    }
  });

  it('拒绝 11 类之外的类型', () => {
    expect(() => knowledgeEntryTypeSchema.parse('outline')).toThrow();
    expect(() => knowledgeEntryTypeSchema.parse('unknown')).toThrow();
  });

  it('type_source 三态、type_confidence 0–1', () => {
    for (const source of ['auto', 'manual', 'user_override']) {
      expect(knowledgeTypeSourceSchema.parse(source)).toBe(source);
    }
    expect(() => knowledgeTypeSourceSchema.parse('auto2')).toThrow();
    expect(knowledgeTypeConfidenceSchema.parse(0.5)).toBe(0.5);
    expect(knowledgeTypeConfidenceSchema.parse(0)).toBe(0);
    expect(knowledgeTypeConfidenceSchema.parse(1)).toBe(1);
    expect(() => knowledgeTypeConfidenceSchema.parse(-0.1)).toThrow();
    expect(() => knowledgeTypeConfidenceSchema.parse(1.1)).toThrow();
  });

  it('origin 补齐 coze_import', () => {
    for (const origin of ['manual', 'upload', 'markdown_import', 'backup', 'ref_copy', 'coze_import']) {
      expect(knowledgeOriginSchema.parse(origin)).toBe(origin);
    }
    expect(() => knowledgeOriginSchema.parse('legacy')).toThrow();
  });

  it('detect_type 响应 confidence 为 0–1 数值', () => {
    const parsed = knowledgeDetectTypeResponseSchema.parse({
      type: 'character',
      confidence: 0.78,
      reasons: ['检测到角色档案结构'],
      warnings: []
    });
    expect(parsed.confidence).toBe(0.78);
    expect(() =>
      knowledgeDetectTypeResponseSchema.parse({ type: 'character', confidence: 'high', reasons: [], warnings: [] })
    ).toThrow();
  });

  it('knowledgeStructuredSchema 支持 11 类新结构并拒绝未知 entry_type', () => {
    // article 新结构（paragraphs + key_points 3–8 + summary 100–300 + tag_list）
    expect(
      knowledgeStructuredSchema.parse({
        entry_type: 'article',
        paragraphs: [{ order: 1, content: 'p' }],
        key_points: ['a', 'b', 'c'],
        summary: 's'.repeat(100),
        tag_list: ['t']
      })
    ).toEqual({
      entry_type: 'article',
      paragraphs: [{ order: 1, content: 'p' }],
      key_points: ['a', 'b', 'c'],
      summary: 's'.repeat(100),
      tag_list: ['t']
    });

    // character 新结构（P0）
    expect(
      knowledgeStructuredSchema.parse({
        entry_type: 'character',
        name: '林晚',
        identity: '独立侦探',
        personality: ['冷静', '执拗', '敏感'],
        background: 'b'.repeat(100)
      })
    ).toMatchObject({ entry_type: 'character', name: '林晚' });

    // plot_template 新结构（P0）
    expect(
      knowledgeStructuredSchema.parse({
        entry_type: 'plot_template',
        structure_name: '三幕',
        description: 'desc',
        beats: [{ name: 'setup', order: 1, description: 'd' }]
      })
    ).toMatchObject({ entry_type: 'plot_template', structure_name: '三幕' });

    // reference_work / technique / reader_feedback / timeline（P1/P2）
    expect(
      knowledgeStructuredSchema.parse({
        entry_type: 'reference_work',
        work_title: '三体',
        strengths: ['s'],
        weaknesses: [],
        key_techniques: ['t'],
        takeaways: ['k']
      })
    ).toMatchObject({ entry_type: 'reference_work', work_title: '三体' });

    expect(
      knowledgeStructuredSchema.parse({
        entry_type: 'technique',
        technique_name: '伏笔',
        description: 'desc',
        steps: ['s1'],
        examples: [],
        common_mistakes: []
      })
    ).toMatchObject({ entry_type: 'technique', technique_name: '伏笔' });

    expect(
      knowledgeStructuredSchema.parse({
        entry_type: 'reader_feedback',
        source: '豆瓣',
        positive_points: ['好'],
        negative_points: ['差'],
        action_suggestions: ['改']
      })
    ).toMatchObject({ entry_type: 'reader_feedback', source: '豆瓣' });

    expect(
      knowledgeStructuredSchema.parse({
        entry_type: 'timeline',
        title: '时间线',
        events: [{ date_or_order: '1', event: 'e' }],
        scope: 'story_world'
      })
    ).toMatchObject({ entry_type: 'timeline', title: '时间线' });

    // 未知 entry_type 必须拒绝
    expect(() => knowledgeStructuredSchema.parse({ entry_type: 'legacy', foo: 'bar' })).toThrow();
  });

  it('search query types 数组支持 11 类', () => {
    const parsed = knowledgeSearchQuerySchema.parse({
      scope: 'global',
      types: ['character', 'plot_template', 'timeline']
    });
    expect(parsed.types).toEqual(['character', 'plot_template', 'timeline']);
  });

  // ── R02：响应体只读宽类型分支（存量降级，06-设计更新 §3.4） ──
  // 同一次测试中两条路径分别断言：
  //   ① 响应宽类型（knowledgeStructuredResponseSchema）接受旧字段结构，避免存量详情接口 422；
  //   ② 请求严格 schema（knowledgeStructuredSchema / knowledgeEntryPatchRequestSchema）必须拒绝同一对象（422）。
  it('响应宽类型接受旧字段结构，请求严格 schema 拒绝同一对象', () => {
    // ① 响应体：含旧字段的 structured 必须能通过
    const parsed = knowledgeStructuredResponseSchema.parse(legacyStructured);
    expect(parsed).toMatchObject({
      entry_type: 'article',
      sections: [{ heading: '一、背景', content: '旧字段 sections' }],
      method: '文献综述'
    });

    // ② 请求体：同一旧字段对象必须被拒绝
    expect(() => knowledgeStructuredSchema.parse(legacyStructured)).toThrow();
    expect(() =>
      knowledgeEntryPatchRequestSchema.parse({ structured: legacyStructured, expected_version: 0 })
    ).toThrow();
  });

  it('详情响应 structured 字段接受旧结构并保留只读语义', () => {
    const detail = knowledgeEntryDetailSchema.parse({
      kind: 'entry',
      id: '00000000-0000-0000-0000-000000000001',
      entry_type: 'article',
      type_source: 'manual',
      title: '旧数据条目',
      excerpt: '旧数据摘要',
      tags: [],
      structure_status: 'ready',
      favorite: false,
      pinned: false,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      original_text: '原文',
      structured: legacyStructured,
      outline: null,
      version: 0,
      content_hash: 'a'.repeat(64)
    });
    expect(detail.structured).toMatchObject({ entry_type: 'article', sections: legacyStructured.sections });
  });

  // ── R10：批量操作端点 schema（07-变更任务规划 §R10） ──
  describe('batch endpoints', () => {
    const EID = '00000000-0000-0000-0000-000000000001';
    const EID2 = '00000000-0000-0000-0000-000000000002';

    it('上限常量与既有 entry_ids 口径一致（≤200）', () => {
      expect(KNOWLEDGE_BATCH_MAX).toBe(200);
    });

    it('export 请求：entry_ids 1..200，scope 默认 global，work_id 可选', () => {
      const parsed = knowledgeBatchExportRequestSchema.parse({ entry_ids: [EID, EID2] });
      expect(parsed.scope).toBe('global');
      expect(parsed.entry_ids).toEqual([EID, EID2]);
      const withWork = knowledgeBatchExportRequestSchema.parse({
        entry_ids: [EID],
        scope: 'work',
        work_id: EID
      });
      expect(withWork.scope).toBe('work');
    });

    it('export 请求：空 entry_ids 拒绝；超 200 拒绝', () => {
      expect(() => knowledgeBatchExportRequestSchema.parse({ entry_ids: [] })).toThrow();
      const many = Array.from({ length: KNOWLEDGE_BATCH_MAX + 1 }, (_, i) =>
        `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`
      );
      expect(() => knowledgeBatchExportRequestSchema.parse({ entry_ids: many })).toThrow();
    });

    it('flags 请求：favorite/pinned 至少一个，否则拒绝', () => {
      expect(
        knowledgeBatchFlagsRequestSchema.parse({ entry_ids: [EID], favorite: true })
      ).toMatchObject({ favorite: true });
      expect(
        knowledgeBatchFlagsRequestSchema.parse({ entry_ids: [EID], pinned: false })
      ).toMatchObject({ pinned: false });
      expect(() => knowledgeBatchFlagsRequestSchema.parse({ entry_ids: [EID] })).toThrow();
    });

    it('delete 请求：接受 entry_ids 与 scope；未知键拒绝（strict）', () => {
      const parsed = knowledgeBatchDeleteRequestSchema.parse({ entry_ids: [EID], scope: 'work' });
      expect(parsed.scope).toBe('work');
      expect(() =>
        knowledgeBatchDeleteRequestSchema.parse({ entry_ids: [EID], extra: true })
      ).toThrow();
    });
  });
});

// W18 T04：列表可扫读 preview / flags（知识库强化设计-P1P2 §3.2）
describe('knowledge entry preview / flags', () => {
  const baseSummary = {
    kind: 'entry' as const,
    id: '00000000-0000-0000-0000-000000000001',
    entry_type: 'article' as const,
    title: '条目',
    excerpt: '摘要',
    tags: [],
    structure_status: 'ready' as const,
    favorite: false,
    pinned: false,
    created_at: '2026-12-16T00:00:00.000Z',
    updated_at: '2026-12-16T00:00:00.000Z'
  };

  it('新字段可选：不带 preview/flags 的旧摘要仍通过', () => {
    expect(() => knowledgeEntrySummarySchema.parse(baseSummary)).not.toThrow();
  });

  it('带 preview 与 flags 的摘要通过，且 flags 限四值', () => {
    const parsed = knowledgeEntrySummarySchema.parse({
      ...baseSummary,
      preview: { type: 'article', lines: ['第一行', '第二行'], badge: '大纲' },
      flags: ['has_refs', 'needs_review']
    });
    expect(parsed.preview?.lines).toEqual(['第一行', '第二行']);
    expect(parsed.flags).toEqual(['has_refs', 'needs_review']);
    expect(() =>
      knowledgeEntrySummarySchema.parse({ ...baseSummary, flags: ['unknown'] })
    ).toThrow();
  });

  it('preview 行数上限 3、单行长度上限 120，未知键拒绝', () => {
    expect(() =>
      knowledgeEntryPreviewSchema.parse({ type: 'article', lines: ['a', 'b', 'c', 'd'] })
    ).toThrow();
    expect(() =>
      knowledgeEntryPreviewSchema.parse({ type: 'article', lines: ['x'.repeat(121)] })
    ).toThrow();
    expect(() =>
      knowledgeEntryPreviewSchema.parse({ type: 'article', lines: [], extra: true })
    ).toThrow();
    expect(knowledgeEntryPreviewSchema.parse({ type: 'timeline', lines: ['起 – 止'] }).lines).toEqual(['起 – 止']);
  });

  it('详情继承摘要的 preview/flags 可选字段', () => {
    expect(() =>
      knowledgeEntryDetailSchema.parse({
        ...baseSummary,
        original_text: '正文',
        structured: null,
        outline: null,
        version: 1,
        content_hash: 'h',
        preview: { type: 'article', lines: ['预览'] },
        flags: ['stale']
      })
    ).not.toThrow();
  });
});

// D-5 方案 C：标签双出参（tags 保持展示名 + tag_refs 暴露 slug/scope/work_id）
describe('knowledge entry tag_refs（D-5 C 双出参）', () => {
  const baseSummary = {
    kind: 'entry' as const,
    id: '00000000-0000-0000-0000-000000000001',
    entry_type: 'article' as const,
    title: '条目',
    excerpt: '摘要',
    tags: ['玄幻'],
    structure_status: 'ready' as const,
    favorite: false,
    pinned: false,
    created_at: '2026-12-16T00:00:00.000Z',
    updated_at: '2026-12-16T00:00:00.000Z'
  };
  const authorRef = { slug: '玄幻', name: '玄幻', scope: 'author' as const, work_id: null };

  it('摘要携带 tag_refs，tags 仍为展示名数组', () => {
    const parsed = knowledgeEntrySummarySchema.parse({ ...baseSummary, tag_refs: [authorRef] });
    expect(parsed.tags).toEqual(['玄幻']);
    expect(parsed.tag_refs).toEqual([authorRef]);
  });

  it('旧响应不带 tag_refs 仍可解析（向后兼容）', () => {
    expect(() => knowledgeEntrySummarySchema.parse(baseSummary)).not.toThrow();
  });

  it('详情继承 tag_refs；作品域标签带 work_id', () => {
    const workRef = { slug: '伏笔', name: '伏笔', scope: 'work' as const, work_id: '00000000-0000-0000-0000-000000000009' };
    const detail = knowledgeEntryDetailSchema.parse({
      ...baseSummary,
      tag_refs: [authorRef, workRef],
      original_text: '正文',
      structured: null,
      outline: null,
      version: 1,
      content_hash: 'h'
    });
    expect(detail.tag_refs?.[1]).toEqual(workRef);
  });

  it('tag_refs 校验：scope 枚举、slug/name 非空、未知键拒绝、上限 20', () => {
    expect(() =>
      knowledgeEntrySummarySchema.parse({ ...baseSummary, tag_refs: [{ ...authorRef, scope: 'global' }] })
    ).toThrow();
    expect(() =>
      knowledgeEntrySummarySchema.parse({ ...baseSummary, tag_refs: [{ ...authorRef, slug: '' }] })
    ).toThrow();
    expect(() =>
      knowledgeEntrySummarySchema.parse({ ...baseSummary, tag_refs: [{ ...authorRef, extra: true }] })
    ).toThrow();
    expect(() =>
      knowledgeEntrySummarySchema.parse({ ...baseSummary, tag_refs: Array.from({ length: 21 }, () => authorRef) })
    ).toThrow();
  });

  it('输入侧兼容展示名与 slug（现有只传 name 的调用不破坏）', () => {
    const byName = knowledgeEntryCreateRequestSchema.parse({ scope: 'global', text: '正文', tags: ['玄幻'] });
    expect(byName.tags).toEqual(['玄幻']);
    // slug 与展示名同为 string[] 输入，服务端按 tagSlug() 归一化解析
    const bySlug = knowledgeEntryCreateRequestSchema.parse({ scope: 'global', text: '正文', tags: ['幻想'] });
    expect(bySlug.tags).toEqual(['幻想']);
    expect(() =>
      knowledgeEntryCreateRequestSchema.parse({ scope: 'global', text: '正文', tags: [1] })
    ).toThrow();
    expect(knowledgeEntryPatchRequestSchema.parse({ tags: ['xuanhuan'] }).tags).toEqual(['xuanhuan']);
  });

  it('knowledgeRef 响应同样可选携带 tag_refs', () => {
    const ref = {
      id: '00000000-0000-0000-0000-000000000002',
      title: '引用条目',
      entry_type: 'article' as const,
      tags: ['玄幻'],
      tag_refs: [authorRef],
      excerpt: '摘要',
      status: 'active' as const,
      favorite: false,
      pinned: false,
      created_at: '2026-12-16T00:00:00.000Z'
    };
    expect(knowledgeRefSchema.parse(ref).tag_refs).toEqual([authorRef]);
  });
});

// W18 T01：合并建议契约（知识库强化设计-P1P2 §2.2）
describe('knowledge merge suggestion contract', () => {
  const suggestion = {
    id: '00000000-0000-0000-0000-000000000002',
    source: { id: '00000000-0000-0000-0000-000000000003', title: '《雪中悍刀行》', entry_type: 'article' },
    target: { id: '00000000-0000-0000-0000-000000000004', title: '雪中悍刀行', entry_type: 'article' },
    score: 1,
    status: 'pending' as const,
    expires_at: '2027-01-15T00:00:00.000Z',
    created_at: '2026-12-16T00:00:00.000Z'
  };

  it('建议结构通过，score 越界与未知状态拒绝', () => {
    expect(knowledgeMergeSuggestionSchema.parse(suggestion).score).toBe(1);
    expect(() => knowledgeMergeSuggestionSchema.parse({ ...suggestion, score: 1.2 })).toThrow();
    expect(() => knowledgeMergeSuggestionSchema.parse({ ...suggestion, status: 'merged' })).toThrow();
    expect(() => knowledgeMergeSuggestionSchema.parse({ ...suggestion, extra: true })).toThrow();
  });

  it('列表查询与响应：状态过滤、limit 上限、items/total', () => {
    expect(knowledgeMergeSuggestionListQuerySchema.parse({})).toEqual({});
    expect(knowledgeMergeSuggestionListQuerySchema.parse({ status: 'ignored', limit: '5' })).toEqual({
      status: 'ignored',
      limit: 5
    });
    expect(() => knowledgeMergeSuggestionListQuerySchema.parse({ limit: '101' })).toThrow();
    const list = knowledgeMergeSuggestionListResponseSchema.parse({ items: [suggestion], total: 1 });
    expect(list.items).toHaveLength(1);
  });

  it('扫描请求 dry_run 可选，未知键拒绝', () => {
    expect(knowledgeMergeSuggestionScanRequestSchema.parse({})).toEqual({});
    expect(knowledgeMergeSuggestionScanRequestSchema.parse({ dry_run: true }).dry_run).toBe(true);
    expect(() => knowledgeMergeSuggestionScanRequestSchema.parse({ dryRun: true })).toThrow();
  });
});


// 接口契约 §5.4：条目标签增量（add/remove）与批量上限
describe('knowledge entry tag patch contracts', () => {
  const entryId = crypto.randomUUID();

  it('单条增量：add/remove 缺省为空数组，接受标签名并拒绝未知键', () => {
    expect(knowledgeEntryTagsPatchRequestSchema.parse({})).toEqual({ add: [], remove: [] });
    expect(
      knowledgeEntryTagsPatchRequestSchema.parse({ add: ['玄幻'], remove: ['旧标签'] })
    ).toEqual({ add: ['玄幻'], remove: ['旧标签'] });
    expect(() => knowledgeEntryTagsPatchRequestSchema.parse({ add: [''] })).toThrow();
    expect(() => knowledgeEntryTagsPatchRequestSchema.parse({ add: ['x'.repeat(41)] })).toThrow();
    expect(() => knowledgeEntryTagsPatchRequestSchema.parse({ tags: ['x'] })).toThrow();
  });

  it('批量增量：entry_ids 1..200，超出上限拒绝', () => {
    const ids = (count: number) => Array.from({ length: count }, () => crypto.randomUUID());
    expect(
      knowledgeBatchTagsRequestSchema.parse({ entry_ids: [entryId], add: ['玄幻'] }).add
    ).toEqual(['玄幻']);
    expect(() => knowledgeBatchTagsRequestSchema.parse({ entry_ids: [] })).toThrow();
    expect(() =>
      knowledgeBatchTagsRequestSchema.parse({ entry_ids: ids(KNOWLEDGE_BATCH_MAX + 1) })
    ).toThrow();
  });
});
