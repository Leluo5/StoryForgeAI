import { describe, expect, it } from 'vitest';
import {
  PLOT_FACT_EVENT_TYPES,
  PLOT_FACT_KNOWLEDGE_STATES,
  PLOT_FACT_LIMIT,
  PLOT_FACT_STATUSES,
  plotFactCheckupIssueSchema,
  plotFactCheckupQuerySchema,
  plotFactCheckupResponseSchema,
  plotFactEventChapterQuerySchema,
  plotFactCheckupSummarySchema,
  plotFactCreateRequestSchema,
  plotFactEventCreateRequestSchema,
  plotFactEventSchema,
  plotFactKnowledgeStateSchema,
  plotFactListQuerySchema,
  plotFactMatrixQuerySchema,
  plotFactMatrixListSchema,
  plotFactMatrixSchema,
  plotFactOverviewSchema,
  plotFactPatchRequestSchema,
  plotFactSchema,
  plotFactStatusSchema
} from './plot-fact';

const uuid = () => crypto.randomUUID();

function fact(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    title: '主角母亲身份',
    summary: '只有二皇子知道真相',
    planned_reveal_chapter_id: null,
    status: 'active',
    created_at: '2026-12-02T08:00:00.000Z',
    updated_at: '2026-12-02T08:00:00.000Z',
    ...overrides
  };
}

function event(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    fact_id: uuid(),
    chapter_id: uuid(),
    character_id: null,
    event_type: 'reader_learn',
    note: '',
    created_at: '2026-12-02T08:00:00.000Z',
    ...overrides
  };
}

describe('plot-fact contracts', () => {
  it('合法事实记录通过 strict schema', () => {
    expect(plotFactSchema.parse(fact())).toBeTruthy();
  });

  it('planned_reveal_chapter_id 为 uuid 时通过；summary 允许空串', () => {
    expect(plotFactSchema.parse(fact({ planned_reveal_chapter_id: uuid(), summary: '' }))).toBeTruthy();
  });

  it('status 非法值被拒绝', () => {
    for (const invalid of ['open', 'closed', '', 2]) {
      expect(plotFactSchema.safeParse(fact({ status: invalid })).success).toBe(false);
    }
  });

  it('title / summary 超长被拒绝', () => {
    expect(plotFactSchema.safeParse(fact({ title: 'x'.repeat(101) })).success).toBe(false);
    expect(plotFactSchema.safeParse(fact({ title: 'x'.repeat(100) })).success).toBe(true);
    expect(plotFactSchema.safeParse(fact({ summary: 'x'.repeat(501) })).success).toBe(false);
  });

  it('strict：多余字段与缺字段被拒绝', () => {
    expect(plotFactSchema.safeParse(fact({ extra: 'nope' })).success).toBe(false);
    const { id: _id, ...rest } = fact();
    expect(plotFactSchema.safeParse(rest).success).toBe(false);
  });

  it('合法事件通过；reader_learn 携带角色 / 其余缺角色被拒绝', () => {
    // 契约形状层允许任意组合（互斥约束在请求 refine 与库层 CHECK），
    // 但事件记录必须带 event_type，且 event_type 取值受枚举约束。
    expect(plotFactEventSchema.parse(event())).toBeTruthy();
    expect(
      plotFactEventSchema.parse(event({ event_type: 'character_learn', character_id: uuid() })).id
    ).toBeTruthy();
    for (const invalid of ['read', 'learn', '', 1]) {
      expect(plotFactEventSchema.safeParse(event({ event_type: invalid })).success).toBe(false);
    }
    expect(plotFactEventSchema.safeParse(event({ extra: 1 })).success).toBe(false);
  });

  it('note 超过 200 字被拒绝', () => {
    expect(plotFactEventSchema.safeParse(event({ note: 'x'.repeat(201) })).success).toBe(false);
    expect(plotFactEventSchema.safeParse(event({ note: 'x'.repeat(200) })).success).toBe(true);
  });

  it('新建事实请求：合法通过，status 不在请求内', () => {
    expect(plotFactCreateRequestSchema.parse({ title: '母族封印' })).toEqual({ title: '母族封印' });
    expect(
      plotFactCreateRequestSchema.parse({
        title: '母族封印',
        summary: '只有大祭司知道',
        planned_reveal_chapter_id: uuid()
      })
    ).toBeTruthy();
    // 空标题被 refine 拒绝
    expect(plotFactCreateRequestSchema.safeParse({ title: '' }).success).toBe(false);
    expect(plotFactCreateRequestSchema.safeParse({ title: '   ' }).success).toBe(false);
    // strict：多余字段被拒绝
    expect(plotFactCreateRequestSchema.safeParse({ title: 'x', status: 'archived' }).success).toBe(false);
  });

  it('修改事实请求：空补丁被拒绝，合法部分更新通过', () => {
    expect(plotFactPatchRequestSchema.safeParse({}).success).toBe(false);
    expect(plotFactPatchRequestSchema.parse({ status: 'archived' })).toEqual({ status: 'archived' });
    expect(
      plotFactPatchRequestSchema.parse({
        title: '新标题',
        planned_reveal_chapter_id: null
      })
    ).toBeTruthy();
  });

  it('追加事件请求：reader_learn 不带角色通过，其余必填角色', () => {
    expect(
      plotFactEventCreateRequestSchema.parse({
        chapter_id: uuid(),
        event_type: 'reader_learn'
      }).event_type
    ).toBe('reader_learn');
    expect(
      plotFactEventCreateRequestSchema.parse({
        chapter_id: uuid(),
        character_id: uuid(),
        event_type: 'character_learn',
        note: '他在密室听到真相'
      })
    ).toBeTruthy();
    // reader_learn 携带角色 → 违反互斥，被拒绝
    expect(
      plotFactEventCreateRequestSchema.safeParse({
        chapter_id: uuid(),
        character_id: uuid(),
        event_type: 'reader_learn'
      }).success
    ).toBe(false);
    // 非 reader_learn 缺角色 → 被拒绝
    expect(
      plotFactEventCreateRequestSchema.safeParse({
        chapter_id: uuid(),
        event_type: 'character_use'
      }).success
    ).toBe(false);
  });

  it('矩阵查询：chapter_id 必填', () => {
    expect(plotFactMatrixQuerySchema.parse({ chapter_id: uuid() })).toBeTruthy();
    expect(plotFactMatrixQuerySchema.safeParse({}).success).toBe(false);
    expect(plotFactMatrixQuerySchema.safeParse({ chapter_id: '不是uuid' }).success).toBe(false);
  });

  it('知情矩阵：合法通过，角色项字段受约束', () => {
    expect(
      plotFactMatrixSchema.parse({
        fact_id: uuid(),
        chapter_id: uuid(),
        reader_knows: true,
        characters: [
          { character_id: uuid(), name: '柳如烟', state: 'knows' },
          { character_id: uuid(), name: '陈青', state: 'unaware' }
        ]
      })
    ).toBeTruthy();
    expect(
      plotFactMatrixSchema.safeParse({
        fact_id: uuid(),
        chapter_id: uuid(),
        reader_knows: true,
        characters: [{ character_id: uuid(), name: '柳如烟', state: 'knows2' }]
      }).success
    ).toBe(false);
  });

  it('知情矩阵列表：作品级返回每条事实的矩阵数组', () => {
    const single = {
      fact_id: uuid(),
      chapter_id: uuid(),
      reader_knows: false,
      characters: [{ character_id: uuid(), name: '柳如烟', state: 'knows' }]
    };
    expect(plotFactMatrixListSchema.parse([single])).toEqual([single]);
    expect(plotFactMatrixListSchema.parse([])).toEqual([]);
    // 非法项被拒
    expect(
      plotFactMatrixListSchema.safeParse([{ ...single, reader_knows: 'yes' }]).success
    ).toBe(false);
  });

  it('地图数据：合法通过，known_character_ids / issue_codes 为数组', () => {
    expect(
      plotFactOverviewSchema.parse({
        fact_id: uuid(),
        reader_learn_chapter_id: null,
        known_character_ids: [],
        issue_codes: ['F-01']
      })
    ).toBeTruthy();
    expect(
      plotFactOverviewSchema.safeParse({
        fact_id: uuid(),
        reader_learn_chapter_id: null,
        known_character_ids: '不是数组',
        issue_codes: []
      }).success
    ).toBe(false);
  });

  it('作品级列表查询：过滤字段可选，默认返回全部', () => {
    expect(plotFactListQuerySchema.parse({})).toEqual({});
    expect(plotFactListQuerySchema.parse({ status: 'archived', q: '封印' })).toBeTruthy();
    expect(plotFactListQuerySchema.safeParse({ status: 'nope' }).success).toBe(false);
    expect(plotFactListQuerySchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  it('枚举与上限常量与设计一致', () => {
    expect(PLOT_FACT_EVENT_TYPES).toEqual([
      'reader_learn',
      'character_learn',
      'character_forget',
      'character_false_belief',
      'character_use'
    ]);
    expect(PLOT_FACT_KNOWLEDGE_STATES).toEqual(['unaware', 'knows', 'false_belief']);
    expect(PLOT_FACT_STATUSES).toEqual(['active', 'archived']);
    expect(PLOT_FACT_LIMIT).toBe(50);
    expect(plotFactKnowledgeStateSchema.parse('false_belief')).toBe('false_belief');
    expect(plotFactKnowledgeStateSchema.safeParse('half').success).toBe(false);
    expect(plotFactStatusSchema.safeParse('done').success).toBe(false);
  });

  it('体检 issue：F-01 携带 knowledge_state，其余为 null，字段受约束', () => {
    const issue = {
      code: 'F-01',
      severity: 'error',
      fact_id: uuid(),
      chapter_id: uuid(),
      character_id: uuid(),
      knowledge_state: 'unaware',
      message: '角色使用未知事实'
    };
    expect(plotFactCheckupIssueSchema.parse(issue)).toEqual(issue);
    // 非法 severity / code / knowledge_state 被拒
    expect(
      plotFactCheckupIssueSchema.safeParse({ ...issue, severity: 'fatal' }).success
    ).toBe(false);
    expect(
      plotFactCheckupIssueSchema.safeParse({ ...issue, knowledge_state: 'half' }).success
    ).toBe(false);
    // strict：多余字段被拒
    expect(plotFactCheckupIssueSchema.safeParse({ ...issue, extra: 1 }).success).toBe(false);
  });

  it('体检汇总与响应：合法通过，响应含 issues + summary', () => {
    expect(
      plotFactCheckupSummarySchema.parse({ total: 1, errors: 1, warnings: 0, infos: 0 })
    ).toEqual({ total: 1, errors: 1, warnings: 0, infos: 0 });
    expect(
      plotFactCheckupResponseSchema.parse({
        issues: [
          {
            code: 'F-05',
            severity: 'info',
            fact_id: uuid(),
            chapter_id: null,
            character_id: null,
            knowledge_state: null,
            message: '戏剧反讽'
          }
        ],
        summary: { total: 1, errors: 0, warnings: 0, infos: 1 }
      })
    ).toBeTruthy();
    expect(plotFactCheckupSummarySchema.safeParse({ total: -1 }).success).toBe(false);
  });

  it('体检查询：无参数或 fact_id 过滤均可，非法 fact_id 被拒', () => {
    expect(plotFactCheckupQuerySchema.parse({})).toEqual({});
    expect(plotFactCheckupQuerySchema.parse({ fact_id: uuid() })).toBeTruthy();
    expect(plotFactCheckupQuerySchema.safeParse({ fact_id: '不是uuid' }).success).toBe(false);
    expect(plotFactCheckupQuerySchema.safeParse({ extra: 1 }).success).toBe(false);
  });

  // T08：编辑器「本章信息差」侧栏用的本章事件查询（设计 §5.2 v1.1）
  it('本章事件查询：chapter_id 必填且为 uuid，多余字段被拒', () => {
    expect(plotFactEventChapterQuerySchema.parse({ chapter_id: uuid() })).toBeTruthy();
    expect(plotFactEventChapterQuerySchema.safeParse({}).success).toBe(false);
    expect(plotFactEventChapterQuerySchema.safeParse({ chapter_id: '不是uuid' }).success).toBe(false);
    expect(plotFactEventChapterQuerySchema.safeParse({ chapter_id: uuid(), extra: 1 }).success).toBe(false);
  });
});
