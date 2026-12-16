// W18 T03 旧 structured 转换纯函数测试（知识库强化设计-P1P2 §2.1 / §2.3）
// 覆盖：4 类旧结构转换、sections 兜底、已符合新结构跳过、空结构跳过、不可转换标记 failed、
//       非 4 类跳过、转换后必填字段仍缺失时失败。
import { convertLegacyStructured } from './structured-migration';

const LONG_TEXT =
  '这是一段足够长的原文内容，用于在旧摘要不足一百字时补齐摘要长度。写作素材的结构化迁移需要保证摘要字段满足一百到三百字的契约区间，因此测试数据必须足够长。若原文本身偏短，转换会因摘要不足而失败，并由服务层标记待人工处理。';

describe('convertLegacyStructured · article', () => {
  it('旧字符串段落 + 要点 + 短摘要 → 新段落对象与补齐摘要', () => {
    const result = convertLegacyStructured({
      entry_type: 'article',
      structured: {
        paragraphs: ['第一段内容。', '第二段内容。'],
        key_points: ['要点一', '要点二', '要点三'],
        summary: '旧摘要太短。',
        tag_list: ['主题']
      },
      original_text: LONG_TEXT
    });

    expect(result.status).toBe('migrated');
    expect(result.structured).toMatchObject({
      paragraphs: [
        { order: 1, content: '第一段内容。' },
        { order: 2, content: '第二段内容。' }
      ],
      key_points: ['要点一', '要点二', '要点三'],
      tag_list: ['主题']
    });
    expect((result.structured!.summary as string).length).toBeGreaterThanOrEqual(100);
  });

  it('旧 sections 结构 → 段落 + 小标题补要点', () => {
    const result = convertLegacyStructured({
      entry_type: 'article',
      structured: {
        sections: [
          { heading: '第一节', content: '第一节正文。' },
          { heading: '第二节', content: '第二节正文。' },
          { heading: '第三节', content: '第三节正文。' }
        ],
        summary: LONG_TEXT
      },
      original_text: LONG_TEXT
    });

    expect(result.status).toBe('migrated');
    expect(result.structured!.paragraphs).toHaveLength(3);
    // 旧结构无 key_points：用小标题补齐到 3 条下限
    expect(result.structured!.key_points).toEqual(['第一节', '第二节', '第三节']);
  });

  it('要点不足 3 条时转换失败并给出原因', () => {
    const result = convertLegacyStructured({
      entry_type: 'article',
      structured: { paragraphs: ['正文一。'], key_points: ['只有一个要点'], summary: LONG_TEXT },
      original_text: LONG_TEXT
    });
    expect(result.status).toBe('failed');
    expect(result.reason).toBeTruthy();
  });
});

describe('convertLegacyStructured · paper / novel / inspiration', () => {
  it('paper 旧字段别名（method / findings）映射为五要素', () => {
    const result = convertLegacyStructured({
      entry_type: 'paper',
      structured: {
        keywords: ['A'],
        method: '研究方法',
        findings: '核心结论',
        question: '研究问题',
        limitations: '研究局限'
      },
      original_text: LONG_TEXT
    });

    expect(result.status).toBe('migrated');
    expect(result.structured).toMatchObject({
      research_question: '研究问题',
      research_method: '研究方法',
      core_conclusion: '核心结论',
      limitation: '研究局限'
    });
  });

  it('novel 字符串角色/情节线转换为对象结构', () => {
    const result = convertLegacyStructured({
      entry_type: 'novel',
      structured: {
        characters: ['林川', '苏晚'],
        plot_lines: ['主线一'],
        narrative_style: ['冷峻'],
        world_setting: '架空世界',
        outline: { chapters: [] }
      },
      original_text: LONG_TEXT
    });

    expect(result.status).toBe('migrated');
    expect(result.structured).toMatchObject({
      characters: [
        { name: '林川', description: '' },
        { name: '苏晚', description: '' }
      ],
      plot_lines: [{ type: 'main', summary: '主线一' }],
      narrative_style: ['冷峻'],
      world_setting: '架空世界'
    });
    expect(result.structured).not.toHaveProperty('outline');
  });

  it('inspiration 旧 completion 映射为 enriched_text', () => {
    const result = convertLegacyStructured({
      entry_type: 'inspiration',
      structured: { completion: '补全内容', independent: false },
      original_text: '灵感原文'
    });

    expect(result.status).toBe('migrated');
    expect(result.structured).toMatchObject({
      raw_text: '灵感原文',
      enriched_text: '补全内容',
      related_ids: []
    });
  });

  it('非字符串 related_ids 过滤，非法 id 不进入新结构', () => {
    const result = convertLegacyStructured({
      entry_type: 'inspiration',
      structured: { raw_text: '原文', related_ids: ['not-a-uuid', '123'] },
      original_text: '灵感原文'
    });
    expect(result.status).toBe('migrated');
    expect(result.structured!.related_ids).toEqual([]);
  });
});

describe('convertLegacyStructured · 跳过与失败边界', () => {
  it('已符合新结构的条目不重复迁移', () => {
    const result = convertLegacyStructured({
      entry_type: 'article',
      structured: {
        paragraphs: [{ order: 1, content: '正文' }],
        key_points: ['一', '二', '三'],
        summary: LONG_TEXT,
        tag_list: []
      },
      original_text: LONG_TEXT
    });
    expect(result).toEqual({ status: 'skipped', reason: 'already_current' });
  });

  it('空结构与非 4 类跳过', () => {
    expect(convertLegacyStructured({ entry_type: 'article', structured: null, original_text: 'x' }).status).toBe('skipped');
    expect(convertLegacyStructured({ entry_type: 'character', structured: { name: '甲' }, original_text: 'x' }).status).toBe('skipped');
  });
});
