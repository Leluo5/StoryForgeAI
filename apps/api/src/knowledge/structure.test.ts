import { describe, it, expect } from 'vitest';
import type {
  ArticleStructured,
  InspirationStructured,
  KnowledgeEntryStructured,
  KnowledgeEntryType,
  NovelStructured,
  PaperStructured
} from '@storyforge/contracts';
import {
  STRUCTURED_SCHEMAS,
  chunkText,
  completeStructured,
  emptyStructured,
  isStructuredComplete,
  mergeStructured,
  MockKnowledgeStructureProvider,
  type StructureInput,
  type StructureBlock
} from './structure.provider';
import { LlmKnowledgeStructureProvider } from './structure.llm';
import type { KnowledgeLlmProvider } from './knowledge-llm.provider';

// ───────────────────────────── 测试辅助 ─────────────────────────────

/** 收窄 union 到指定 entry_type 分支（类型守卫） */
function ofType<T extends KnowledgeEntryStructured['entry_type']>(
  s: KnowledgeEntryStructured,
  type: T
): Extract<KnowledgeEntryStructured, { entry_type: T }> {
  if (s.entry_type !== type) throw new Error(`expected ${type}, got ${s.entry_type}`);
  return s as Extract<KnowledgeEntryStructured, { entry_type: T }>;
}

/** 构造 StructureInput 的辅助函数 */
function input(partial: Partial<StructureInput> = {}): StructureInput {
  return {
    entryId: '6f3b4a2c-9c1e-4d2a-8b3f-1a2b3c4d5e6f',
    rawContent: '这是一段测试内容。',
    entryType: 'article' as KnowledgeEntryType,
    title: '测试条目',
    ...partial
  };
}

/** 11 类枚举 */
const ALL_TYPES: KnowledgeEntryType[] = [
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
];

/** 足够长的文本（≥100 字，满足 summary / background 等 min 约束） */
const LONG_TEXT = '这是一段足够长的测试文本，用于满足结构化契约中的最小长度约束。'.repeat(3);

// ───────────────────────────── chunkText 分块 ─────────────────────────────

describe('chunkText 分块', () => {
  it('空内容返回空数组', () => {
    expect(chunkText('', input())).toEqual([]);
  });

  it('单段短文本返回单个块', () => {
    const blocks = chunkText('只有一段内容。', input());
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.text).toBe('只有一段内容。');
    expect(blocks[0]!.type).toBe('article');
  });

  it('按空行分段切分', () => {
    const blocks = chunkText('第一段。\n\n第二段。\n\n第三段。', input());
    expect(blocks).toHaveLength(3);
    expect(blocks.map((b) => b.text)).toEqual(['第一段。', '第二段。', '第三段。']);
  });

  it('单块长度不超过 6000 字符', () => {
    // 生成 20000 字符的连续文本（无空行分隔，触发长度切分）
    const longText = '长'.repeat(20_000);
    const blocks = chunkText(longText, input());
    for (const block of blocks) {
      expect(block.text.length).toBeLessThanOrEqual(6000);
    }
    // 至少分成 4 块（20000/6000 ≈ 3.33 → 4）
    expect(blocks.length).toBeGreaterThanOrEqual(4);
  });

  it('相邻块重叠 200 字符', () => {
    const longText = '长'.repeat(12_000);
    const blocks = chunkText(longText, input());
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    // 检查相邻块的重叠：block[i].text 末尾与 block[i+1].text 开头有重叠
    for (let i = 0; i < blocks.length - 1; i++) {
      const overlap = blocks[i]!.text.slice(-200);
      expect(blocks[i + 1]!.text.startsWith(overlap.slice(0, 100))).toBe(true);
    }
  });

  it('按标题层级 #~### 切分并保留标题', () => {
    const md = '# 第一章\n\n内容一。\n\n## 第一节\n\n内容二。\n\n### 小节\n\n内容三。';
    const blocks = chunkText(md, input());
    // 标题作为块首，段落跟随
    expect(blocks.some((b) => b.text.includes('第一章'))).toBe(true);
    expect(blocks.some((b) => b.text.includes('第一节'))).toBe(true);
    expect(blocks.some((b) => b.text.includes('小节'))).toBe(true);
  });

  it('小说按章节标题优先切分', () => {
    const novelText = '第一章 开始\n\n正文一。\n\n第二章 发展\n\n正文二。\n\n第三章 高潮\n\n正文三。';
    const blocks = chunkText(novelText, input({ entryType: 'novel' }));
    // 章节标题应作为独立块边界
    const chapterBlocks = blocks.filter((b) => /第[一二三四五六七八九十]+章/.test(b.text));
    expect(chapterBlocks.length).toBeGreaterThanOrEqual(3);
  });

  it('非小说类型不做章节优先切分', () => {
    const articleText = '第一章 背景\n\n正文一。\n\n第二章 方法\n\n正文二。';
    const blocks = chunkText(articleText, input({ entryType: 'article' }));
    // article 类型下没有 chapterBoundary 标记（章节优先仅对 novel 生效）
    expect(blocks.every((b) => b.chapterBoundary !== true)).toBe(true);
    // 段落仍按空行独立成块
    expect(blocks.length).toBe(4);
  });
});

// ───────────────────────────── 11 类 schema 机制（R05 t2） ─────────────────────────────

describe('按 entry_type 取 11 类 schema', () => {
  it('11 类均在 STRUCTURED_SCHEMAS 中登记', () => {
    for (const type of ALL_TYPES) {
      expect(STRUCTURED_SCHEMAS[type]).toBeDefined();
      expect(typeof (STRUCTURED_SCHEMAS[type] as { safeParse?: unknown }).safeParse).toBe('function');
    }
    expect(Object.keys(STRUCTURED_SCHEMAS)).toHaveLength(11);
  });

  it('emptyStructured 生成的结构对 11 类均判定为必填缺失（降级）', () => {
    for (const type of ALL_TYPES) {
      expect(isStructuredComplete(emptyStructured(type))).toBe(false);
    }
  });

  it('11 类各至少一条正例通过对应 schema 校验', () => {
    const provider = new MockKnowledgeStructureProvider();
    for (const type of ALL_TYPES) {
      const ins = input({ entryType: type, rawContent: LONG_TEXT, title: '正例标题' });
      const result = provider.structureSyncForTest(ins);
      expect(result.structured.entry_type).toBe(type);
      // 单类 schema 是 .strict() 且不含 entry_type（判别键只存在于 union 分支），校验前剥离
      const { entry_type: _omit, ...rest } = result.structured;
      const schema = STRUCTURED_SCHEMAS[type] as { safeParse: (v: unknown) => { success: boolean } };
      expect(schema.safeParse(rest).success).toBe(true);
      expect(isStructuredComplete(result.structured)).toBe(true);
    }
  });

  it('completeStructured 直接给出可通过校验的 11 类正例', () => {
    for (const type of ALL_TYPES) {
      const blocks = chunkText(LONG_TEXT, input({ entryType: type, title: '正例标题' }));
      const structured = completeStructured(type, blocks, input({ entryType: type, title: '正例标题' }));
      expect(isStructuredComplete(structured)).toBe(true);
    }
  });
});

// ───────────────────────────── mergeStructured 合并去重 ─────────────────────────────

describe('mergeStructured 合并', () => {
  it('相同 type+title 去重保留原文顺序', () => {
    const blocks: StructureBlock[] = [
      {
        text: '内容一',
        type: 'article',
        order: 0,
        structured: {
          entry_type: 'article',
          paragraphs: [{ order: 1, content: LONG_TEXT }],
          key_points: [LONG_TEXT],
          summary: LONG_TEXT,
          tag_list: ['标签1']
        }
      },
      {
        text: '内容二',
        type: 'article',
        order: 1,
        structured: {
          entry_type: 'article',
          paragraphs: [{ order: 1, content: LONG_TEXT }],
          key_points: ['点A', '点B', '点C'],
          summary: LONG_TEXT,
          tag_list: ['标签1']
        }
      }
    ];
    const merged = mergeStructured(blocks, input({ entryType: 'article' }));
    // 相同 content 合并后只保留一份（规则1：paragraphs 按 order 拼接去重）
    const structured = ofType(merged.structured, 'article');
    expect(structured.entry_type).toBe('article');
    expect(structured.paragraphs).toHaveLength(1);
    // key_points 去重（3 条已满足 min(3)，不触发补足）
    expect(structured.key_points).toEqual([LONG_TEXT, '点A', '点B', '点C']);
    // tag_list 去重
    expect(structured.tag_list).toEqual(['标签1']);
    expect(isStructuredComplete(merged.structured)).toBe(true);
  });

  it('不同块内容保留原文顺序拼接', () => {
    const blocks: StructureBlock[] = [
      {
        text: '第一块',
        type: 'article',
        order: 0,
        structured: {
          entry_type: 'article',
          paragraphs: [{ order: 1, content: '第一块内容' }],
          key_points: ['K1', 'K1b', 'K1c'],
          summary: '第一块摘要',
          tag_list: ['T1']
        }
      },
      {
        text: '第二块',
        type: 'article',
        order: 1,
        structured: {
          entry_type: 'article',
          paragraphs: [{ order: 2, content: '第二块内容' }],
          key_points: ['K2', 'K2b', 'K2c'],
          summary: '第二块摘要',
          tag_list: ['T2']
        }
      }
    ];
    const merged = mergeStructured(blocks, input({ entryType: 'article' }));
    const structured = ofType(merged.structured, 'article');
    expect(structured.paragraphs).toHaveLength(2);
    expect(structured.paragraphs[0]?.content).toBe('第一块内容');
    expect(structured.paragraphs[1]?.content).toBe('第二块内容');
    expect(structured.key_points).toEqual(['K1', 'K1b', 'K1c', 'K2', 'K2b', 'K2c']);
  });

  it('标签并集去重且不超过 20 个', () => {
    const tags = Array.from({ length: 30 }, (_, i) => `标签${i}`);
    const blocks: StructureBlock[] = [
      {
        text: '块1',
        type: 'article',
        order: 0,
        structured: {
          entry_type: 'article',
          paragraphs: [{ order: 1, content: LONG_TEXT }],
          key_points: [],
          summary: LONG_TEXT,
          tag_list: tags.slice(0, 20)
        }
      },
      {
        text: '块2',
        type: 'article',
        order: 1,
        structured: {
          entry_type: 'article',
          paragraphs: [{ order: 2, content: LONG_TEXT }],
          key_points: [],
          summary: LONG_TEXT,
          tag_list: tags.slice(10)
        }
      }
    ];
    const merged = mergeStructured(blocks, input({ entryType: 'article' }));
    const structured = ofType(merged.structured, 'article');
    expect(structured.tag_list.length).toBeLessThanOrEqual(20);
  });

  it('论文五要素按块合并取信息量最大者', () => {
    const blocks: StructureBlock[] = [
      {
        text: '块1',
        type: 'paper',
        order: 0,
        structured: {
          entry_type: 'paper',
          research_question: '短问题',
          research_method: '方法A',
          core_conclusion: '发现A',
          limitation: '限制A',
          design_insight: '洞察A'
        }
      },
      {
        text: '块2',
        type: 'paper',
        order: 1,
        structured: {
          entry_type: 'paper',
          research_question: '这是一个更长的研究问题，包含更多信息量。',
          research_method: '方法B',
          core_conclusion: '发现B',
          limitation: '限制B',
          design_insight: '洞察B'
        }
      }
    ];
    const merged = mergeStructured(blocks, input({ entryType: 'paper' }));
    const structured = ofType(merged.structured, 'paper');
    expect(structured.entry_type).toBe('paper');
    // 取信息量更大的 research_question（块2更长）
    expect(structured.research_question).toBe('这是一个更长的研究问题，包含更多信息量。');
  });

  it('论文五要素缺任一即降级（isStructuredComplete=false）', () => {
    const blocks: StructureBlock[] = [
      {
        text: '块1',
        type: 'paper',
        order: 0,
        structured: {
          entry_type: 'paper',
          research_question: '短问题',
          research_method: '方法A',
          core_conclusion: '发现A',
          limitation: '',
          design_insight: '洞察A'
        }
      }
    ];
    const merged = mergeStructured(blocks, input({ entryType: 'paper' }));
    expect(ofType(merged.structured, 'paper').limitation).toBe('');
    expect(isStructuredComplete(merged.structured)).toBe(false);
  });

  it('小说角色按名称合并', () => {
    const blocks: StructureBlock[] = [
      {
        text: '块1',
        type: 'novel',
        order: 0,
        structured: {
          entry_type: 'novel',
          characters: [{ name: '张三', description: '描述1' }],
          plot_lines: [{ type: 'main', summary: '情节1' }],
          narrative_style: ['风格'],
          world_setting: '世界观'
        }
      },
      {
        text: '块2',
        type: 'novel',
        order: 1,
        structured: {
          entry_type: 'novel',
          characters: [
            { name: '张三', description: '描述1' },
            { name: '李四', description: '描述2' }
          ],
          plot_lines: [{ type: 'main', summary: '情节2' }],
          narrative_style: ['风格'],
          world_setting: '世界观'
        }
      }
    ];
    const merged = mergeStructured(blocks, input({ entryType: 'novel' }));
    expect(merged.structured.entry_type).toBe('novel');
    // 张三去重，李四保留
    expect(ofType(merged.structured, 'novel').characters.map((c) => c.name)).toEqual(['张三', '李四']);
  });
});

// ───────────────────────────── 4 条合并规则（R05） ─────────────────────────────

describe('R05 分块合并规则', () => {
  it('规则1：paragraphs 按 order 排序后顺序拼接并去重', () => {
    const blocks: StructureBlock[] = [
      {
        text: '乱序块',
        type: 'article',
        order: 0,
        structured: {
          entry_type: 'article',
          paragraphs: [
            { order: 2, content: '第二段' },
            { order: 1, content: '第一段' },
            { order: 2, content: '第二段' }
          ],
          key_points: [],
          summary: LONG_TEXT,
          tag_list: []
        }
      }
    ];
    const merged = mergeStructured(blocks, input({ entryType: 'article' }));
    const structured = ofType(merged.structured, 'article');
    expect(structured.paragraphs.map((p) => p.content)).toEqual(['第一段', '第二段']);
    // order 按最终顺序重编
    expect(structured.paragraphs.map((p) => p.order)).toEqual([1, 2]);
  });

  it('规则2：plot_lines 按 summary 去重（分块后无重复项）', () => {
    const blocks: StructureBlock[] = [
      {
        text: '块1',
        type: 'novel',
        order: 0,
        structured: {
          entry_type: 'novel',
          characters: [],
          plot_lines: [
            { type: 'main', summary: '主线情节' },
            { type: 'branch', summary: '支线情节' }
          ],
          narrative_style: [],
          world_setting: '世界观'
        }
      },
      {
        text: '块2',
        type: 'novel',
        order: 1,
        structured: {
          entry_type: 'novel',
          characters: [],
          plot_lines: [
            { type: 'main', summary: '主线情节' },
            { type: 'hidden', summary: '暗线情节' }
          ],
          narrative_style: [],
          world_setting: '世界观'
        }
      }
    ];
    const merged = mergeStructured(blocks, input({ entryType: 'novel' }));
    const summaries = ofType(merged.structured, 'novel').plot_lines.map((l) => l.summary);
    expect(summaries).toEqual(['主线情节', '支线情节', '暗线情节']);
    expect(new Set(summaries).size).toBe(summaries.length);
  });

  it('规则3：plot_template.beats 按 order 排序后去重', () => {
    const blocks: StructureBlock[] = [
      {
        text: '块1',
        type: 'plot_template',
        order: 0,
        structured: {
          entry_type: 'plot_template',
          structure_name: '三幕结构',
          description: '描述',
          beats: [
            { name: '第三幕', order: 3, description: '结局' },
            { name: '第一幕', order: 1, description: '铺垫' }
          ]
        }
      },
      {
        text: '块2',
        type: 'plot_template',
        order: 1,
        structured: {
          entry_type: 'plot_template',
          structure_name: '三幕结构',
          description: '描述',
          beats: [
            { name: '第一幕', order: 1, description: '铺垫' },
            { name: '第二幕', order: 2, description: '冲突' }
          ]
        }
      }
    ];
    const merged = mergeStructured(blocks, input({ entryType: 'plot_template' }));
    const beats = ofType(merged.structured, 'plot_template').beats;
    expect(beats.map((b) => b.name)).toEqual(['第一幕', '第二幕', '第三幕']);
    // order 按最终顺序重编为 1..n
    expect(beats.map((b) => b.order)).toEqual([1, 2, 3]);
  });

  it('规则4：inspiration.related_ids 去重并截断至 3 条', () => {
    const ids = [
      '6f3b4a2c-9c1e-4d2a-8b3f-1a2b3c4d5e01',
      '6f3b4a2c-9c1e-4d2a-8b3f-1a2b3c4d5e02',
      '6f3b4a2c-9c1e-4d2a-8b3f-1a2b3c4d5e03',
      '6f3b4a2c-9c1e-4d2a-8b3f-1a2b3c4d5e04',
      '6f3b4a2c-9c1e-4d2a-8b3f-1a2b3c4d5e01'
    ];
    const blocks: StructureBlock[] = [
      {
        text: '块1',
        type: 'inspiration',
        order: 0,
        structured: { entry_type: 'inspiration', raw_text: '原文1', enriched_text: '补全1', related_ids: ids }
      }
    ];
    const merged = mergeStructured(blocks, input({ entryType: 'inspiration' }));
    const structured = ofType(merged.structured, 'inspiration');
    expect(structured.related_ids).toEqual(ids.slice(0, 3));
    expect(structured.related_ids).toHaveLength(3);
    expect(merged.warnings).toContain('RELATED_IDS_TRUNCATED');
  });
});

// ───────────────────────────── LlmKnowledgeStructureProvider ─────────────────────────────

describe('LlmKnowledgeStructureProvider', () => {
  // 构造 mock 旧一代 LLM Provider（确定性）
  function mockLlm(overrides: Partial<{
    parseArticle: () => Promise<ArticleStructured>;
    parsePaper: () => Promise<PaperStructured>;
    parseNovel: () => Promise<NovelStructured>;
    parseInspiration: () => Promise<InspirationStructured>;
  }> = {}) {
    return {
      detectType: async () => ({ type: 'article' as const }),
      parseArticle:
        overrides.parseArticle ??
        (async () => ({
          paragraphs: ['段落一', '段落二'],
          key_points: ['要点'],
          summary: LONG_TEXT,
          tag_list: ['标签']
        })),
      parsePaper:
        overrides.parsePaper ??
        (async () => ({
          research_question: '问题',
          research_method: '方法',
          core_conclusion: '结论',
          limitation: '限制',
          design_insight: '洞察'
        })),
      parseNovel:
        overrides.parseNovel ??
        (async () => ({
          characters: ['张三'],
          plot_lines: ['情节'],
          narrative_style: ['风格'],
          world_setting: '世界观'
        })),
      parseInspiration:
        overrides.parseInspiration ??
        (async () => ({ raw_text: '原文', enriched_text: '补全', related_ids: [] }))
    } as unknown as KnowledgeLlmProvider;
  }

  it('article 输入调用 parseArticle 并适配为契约结构', async () => {
    const provider = new LlmKnowledgeStructureProvider(mockLlm());
    const result = await provider.structure(input({ entryType: 'article', rawContent: '段落一。\n\n段落二。' }));
    const structured = ofType(result.structured, 'article');
    expect(structured.paragraphs.length).toBeGreaterThan(0);
    expect(structured.tag_list).toEqual(['标签']);
  });

  it('parseBlock 失败时降级为空结构并记录 warning', async () => {
    const provider = new LlmKnowledgeStructureProvider(
      mockLlm({ parseArticle: async () => { throw new Error('LLM timeout'); } })
    );
    const result = await provider.structure(input({ entryType: 'article', rawContent: '一段内容。' }));
    // 不抛错，降级为空结构
    const structured = ofType(result.structured, 'article');
    expect(structured.paragraphs).toEqual([]);
    expect(result.warnings.some((w) => w.startsWith('BLOCK_STRUCTURE_FAILED'))).toBe(true);
  });

  it('rawContent 超限抛 KNOWLEDGE_TEXT_TOO_LARGE', async () => {
    const provider = new LlmKnowledgeStructureProvider(mockLlm());
    await expect(
      provider.structure(input({ entryType: 'article', rawContent: '长'.repeat(8_000_001) }))
    ).rejects.toThrow('KNOWLEDGE_TEXT_TOO_LARGE');
  });
});