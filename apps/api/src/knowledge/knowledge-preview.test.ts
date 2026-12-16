// W18 T04 列表可扫读纯函数测试（知识库强化设计-P1P2 §3.2–§3.4）
// 覆盖：11 类条目预览行快照、空字段不产生空行、旧结构化降级、原文兜底、
//       状态簇 has_refs / stale / needs_review / private 与 90 天边界。
import { describe, expect, it } from 'vitest';
import { buildEntryFlags, buildEntryPreview } from './knowledge-preview';

const RAW = '这是一段没有结构化的原文，用于兜底展示。';

describe('buildEntryPreview 11 类', () => {
  it('article：摘要 + 核心观点 + 段落内容，最多 3 行', () => {
    const preview = buildEntryPreview({
      entry_type: 'article',
      original_text: RAW,
      structured: {
        entry_type: 'article',
        summary: '文章摘要',
        key_points: ['观点一', '观点二'],
        paragraphs: [{ order: 1, content: '段落一' }],
        tag_list: []
      }
    });
    expect(preview.type).toBe('article');
    expect(preview.lines).toEqual(['文章摘要', '观点一', '观点二']);
  });

  it('setting：设定项名称与内容优先于文章结构', () => {
    const preview = buildEntryPreview({
      entry_type: 'setting',
      original_text: RAW,
      structured: {
        entry_type: 'setting',
        summary: '设定摘要',
        setting_items: [{ name: '灵力体系', content: '九品十八阶' }]
      }
    });
    expect(preview.lines).toEqual(['灵力体系', '九品十八阶', '设定摘要']);
  });

  it('paper：研究问题截断 40 字 + 核心结论', () => {
    const question = '研究问题'.repeat(20);
    const preview = buildEntryPreview({
      entry_type: 'paper',
      original_text: RAW,
      structured: { research_question: question, core_conclusion: '核心结论' }
    });
    expect(preview.lines[0]!.length).toBeLessThanOrEqual(40);
    expect(preview.lines[0]!.endsWith('…')).toBe(true);
    expect(preview.lines[1]).toBe('核心结论');
  });

  it('novel：角色/情节节点计数 + 风格 + 世界设定，有大纲给 badge', () => {
    const preview = buildEntryPreview({
      entry_type: 'novel',
      original_text: RAW,
      has_outline: true,
      structured: {
        entry_type: 'novel',
        characters: [{ name: '林昭', description: '' }],
        plot_lines: [{ type: 'main', summary: '主线' }],
        narrative_style: ['冷峻'],
        world_setting: '九州大陆'
      }
    });
    expect(preview.lines).toEqual(['角色 1 · 情节节点 1', '冷峻', '九州大陆']);
    expect(preview.badge).toBe('大纲');
  });

  it('inspiration：原文与补全文', () => {
    const preview = buildEntryPreview({
      entry_type: 'inspiration',
      original_text: RAW,
      structured: { raw_text: '雨夜', enriched_text: '雨夜中的告别' }
    });
    expect(preview.lines).toEqual(['雨夜', '雨夜中的告别']);
  });

  it('character：身份与性格合并一行 + 背景', () => {
    const preview = buildEntryPreview({
      entry_type: 'character',
      original_text: RAW,
      structured: { identity: '少年剑客', personality: ['克制', '重诺'], background: '出身寒门' }
    });
    expect(preview.lines).toEqual(['少年剑客 · 克制、重诺', '出身寒门']);
  });

  it('plot_template：结构名 + 节拍数 + 说明', () => {
    const preview = buildEntryPreview({
      entry_type: 'plot_template',
      original_text: RAW,
      structured: {
        structure_name: '三幕式',
        description: '建立-对抗-解决',
        beats: [{ name: '开端' }, { name: '转折' }, { name: '收束' }]
      }
    });
    expect(preview.lines).toEqual(['三幕式', '3 拍', '建立-对抗-解决']);
  });

  it('reference_work：对标作品名 + 拆解要点数 + 技法', () => {
    const preview = buildEntryPreview({
      entry_type: 'reference_work',
      original_text: RAW,
      structured: {
        work_title: '《雪中悍刀行》',
        strengths: ['人物'],
        weaknesses: [],
        key_techniques: ['留白'],
        takeaways: ['节奏', '群像']
      }
    });
    expect(preview.lines).toEqual(['《雪中悍刀行》', '拆解要点 2', '留白']);
  });

  it('technique：技法名 + 适用场景 + 说明', () => {
    const preview = buildEntryPreview({
      entry_type: 'technique',
      original_text: RAW,
      structured: {
        technique_name: '冰山理论',
        description: '只写八分之一',
        applicable_scenes: ['对白'],
        steps: [],
        examples: [],
        common_mistakes: []
      }
    });
    expect(preview.lines).toEqual(['冰山理论', '对白', '只写八分之一']);
  });

  it('reader_feedback：来源 + 好评/差评计数 + 首条优点', () => {
    const preview = buildEntryPreview({
      entry_type: 'reader_feedback',
      original_text: RAW,
      structured: {
        source: '起点评论',
        positive_points: ['节奏紧凑'],
        negative_points: ['结尾仓促', '配角落单'],
        action_suggestions: []
      }
    });
    expect(preview.lines).toEqual(['起点评论', '好评 1 · 差评 2', '节奏紧凑']);
  });

  it('timeline：起止顺序 + 事件数 + 首事件', () => {
    const preview = buildEntryPreview({
      entry_type: 'timeline',
      original_text: RAW,
      structured: {
        title: '主线年表',
        scope: 'story_world',
        events: [
          { date_or_order: '开元元年', event: '少年离乡' },
          { date_or_order: '开元三年', event: '入京' }
        ]
      }
    });
    expect(preview.lines).toEqual(['开元元年 – 开元三年', '2 个事件', '少年离乡']);
  });

  it('缺结构化字段时不产生空行，回退原文首句（单行化）', () => {
    const preview = buildEntryPreview({
      entry_type: 'paper',
      original_text: `\n\n${RAW}\n第二行`,
      structured: null
    });
    expect(preview.lines).toEqual([`${RAW} 第二行`]);
    expect(preview.badge).toBeUndefined();
  });

  it('旧一代结构化结构（sections）降级为预览行', () => {
    const preview = buildEntryPreview({
      entry_type: 'article',
      original_text: RAW,
      structured: { sections: [{ heading: '旧标题', content: '旧正文' }] }
    });
    expect(preview.lines[0]).toBe('旧标题');
    expect(preview.lines[1]).toBe('旧正文');
  });
});

describe('buildEntryFlags 状态簇', () => {
  const now = new Date('2026-12-16T00:00:00.000Z');

  it('有引用 → has_refs；新条目无其他标记', () => {
    expect(
      buildEntryFlags({
        ref_work_count: 2,
        tag_count: 0,
        updated_at: now,
        structure_status: 'ready',
        now
      })
    ).toEqual(['has_refs']);
    expect(
      buildEntryFlags({ tag_count: 0, updated_at: now, structure_status: 'ready', now })
    ).toEqual([]);
  });

  it('90 天未更新且无引用无标签 → stale（边界 90 天命中，89 天不命中）', () => {
    const day = 24 * 60 * 60 * 1000;
    const staleAt = new Date(now.getTime() - 90 * day);
    expect(
      buildEntryFlags({ tag_count: 0, updated_at: staleAt, structure_status: 'ready', now })
    ).toEqual(['stale']);
    expect(
      buildEntryFlags({
        tag_count: 0,
        updated_at: new Date(now.getTime() - 89 * day),
        structure_status: 'ready',
        now
      })
    ).toEqual([]);
    // 有标签或有引用都不降权
    expect(
      buildEntryFlags({ tag_count: 1, updated_at: staleAt, structure_status: 'ready', now })
    ).toEqual([]);
    expect(
      buildEntryFlags({
        ref_work_count: 1,
        tag_count: 0,
        updated_at: staleAt,
        structure_status: 'ready',
        now
      })
    ).toEqual(['has_refs']);
  });

  it('结构化或大纲失败 → needs_review', () => {
    expect(
      buildEntryFlags({ tag_count: 0, updated_at: now, structure_status: 'failed', now })
    ).toEqual(['needs_review']);
    expect(
      buildEntryFlags({
        tag_count: 0,
        updated_at: now,
        structure_status: 'ready',
        outline_status: 'failed',
        now
      })
    ).toEqual(['needs_review']);
  });

  it('作品私有 → private 追加在末位', () => {
    expect(
      buildEntryFlags({
        ref_work_count: 1,
        tag_count: 0,
        updated_at: now,
        structure_status: 'failed',
        visibility: 'work',
        now
      })
    ).toEqual(['has_refs', 'private', 'needs_review']);
  });
});
