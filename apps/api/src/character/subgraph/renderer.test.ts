import { describe, expect, it } from 'vitest';
import type { SubgraphEdge, SubgraphNode } from '@storyforge/contracts';
import { countChars, renderSubgraph } from './renderer';

// M3c-7 T06 渲染与预算单测（纯函数，无数据库）
// 真源：技术方案 §6.2/§6.3、任务规划 T06、门禁 G3；流程 §阶段 5/6/7
// 覆盖：三块模板与空块省略、中心 5 条/邻居 2 条、未建档、硬禁止措辞与去重、
// 四档预算不超限、7 步降级顺序、标签降级步、字符计数（中文 1 字 / 英文 1 字符）。

let counter = 0;
const nextId = (): string => {
  counter += 1;
  return `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
};

function node(overrides: Partial<SubgraphNode> = {}): SubgraphNode {
  return {
    character_id: nextId(),
    name: '沈砚',
    identity: '青云宗首徒',
    personality: '冷静、护短、克制、记仇、寡言、洁癖',
    speech_style: '慢条斯理。偶尔冷笑。',
    tags: [],
    is_seed: true,
    profile_missing: false,
    ...overrides
  };
}

function edge(
  source: SubgraphNode,
  target: SubgraphNode,
  overrides: Partial<SubgraphEdge> = {}
): SubgraphEdge {
  return {
    id: nextId(),
    source_id: source.character_id,
    target_id: target.character_id,
    relation_type: 'family',
    label: '兄妹',
    reverse_label: null,
    priority: 'P0',
    directed: false,
    score: 4015,
    ...overrides
  };
}

describe('renderSubgraph · 模板', () => {
  it('三块齐全：中心 5 条性格 + 语气，邻居 2 条', () => {
    const focus = node({ name: '沈砚' });
    const neighbor = node({
      name: '叶秋',
      identity: '药阁弟子',
      personality: '温和、谨慎、胆小',
      speech_style: '轻声细语',
      is_seed: false
    });
    const outcome = renderSubgraph({
      nodes: [focus, neighbor],
      edges: [edge(focus, neighbor, { label: '恋人', relation_type: 'romance' })],
      budget: 600,
      focusCharacterIds: [focus.character_id]
    });

    expect(outcome.rendered).toContain('【在场角色人设】（来自知识库，请严格遵守）');
    expect(outcome.rendered).toContain('- 沈砚｜青云宗首徒｜冷静、护短、克制、记仇、寡言｜慢条斯理');
    expect(outcome.rendered).toContain('- 叶秋｜药阁弟子｜温和、谨慎｜轻声细语');
    expect(outcome.rendered).toContain('【关系约束】');
    expect(outcome.rendered).toContain('- 沈砚 —[恋人]— 叶秋');
    expect(outcome.rendered).toContain('不得无依据地取消「沈砚」与「叶秋」之间的爱慕/伴侣关系');
    expect(outcome.used).toBe(countChars(outcome.rendered));
    expect(outcome).toMatchObject({ truncated: false, degraded: false, reasons: [] });
  });

  it('空块省略标题：无节点无关系时输出为空串', () => {
    const outcome = renderSubgraph({
      nodes: [],
      edges: [],
      budget: 300,
      focusCharacterIds: []
    });
    expect(outcome.rendered).toBe('');
    expect(outcome.used).toBe(0);
  });

  it('无 P0/P1 边时省略【硬禁止】，仅有 P2 边仍保留关系块', () => {
    const focus = node({ profile_missing: false });
    const ally = node({ name: '顾行', identity: null, personality: '爽朗', speech_style: null, is_seed: false });
    const outcome = renderSubgraph({
      nodes: [focus, ally],
      edges: [edge(focus, ally, { relation_type: 'ally', priority: 'P2', label: '挚友' })],
      budget: 600,
      focusCharacterIds: [focus.character_id]
    });
    expect(outcome.rendered).toContain('- 沈砚 —[挚友]— 顾行');
    expect(outcome.rendered).not.toContain('【硬禁止】');
    expect(outcome.rendered).toContain('- 顾行｜爽朗');
  });

  it('未建档节点只输出姓名，不编造（D12）', () => {
    const focus = node();
    const blank = node({
      name: '无名',
      identity: null,
      personality: '',
      speech_style: null,
      is_seed: false,
      profile_missing: true
    });
    const outcome = renderSubgraph({
      nodes: [focus, blank],
      edges: [],
      budget: 600,
      focusCharacterIds: [focus.character_id]
    });
    expect(outcome.rendered).toContain('- 无名（未建档）');
  });

  it('硬禁止：宿敌措辞且同一对只出一条', () => {
    const focus = node();
    const enemy = node({ name: '裴烬', is_seed: false });
    const outcome = renderSubgraph({
      nodes: [focus, enemy],
      edges: [
        edge(focus, enemy, { relation_type: 'enemy', priority: 'P1', label: '宿敌' }),
        edge(enemy, focus, { relation_type: 'enemy', priority: 'P1', label: '死敌' })
      ],
      budget: 800,
      focusCharacterIds: [focus.character_id]
    });
    expect(outcome.rendered).toContain('不得将「沈砚」与「裴烬」写成已和解或主动同盟（除非用户剧情明确要求）');
    expect(outcome.rendered.match(/已和解或主动同盟/g)).toHaveLength(1);
  });

  it('有向师徒边生成方向规则', () => {
    const master = node({ name: '玄清' });
    const apprentice = node({ name: '沈砚', is_seed: false });
    const outcome = renderSubgraph({
      nodes: [master, apprentice],
      edges: [
        edge(master, apprentice, {
          relation_type: 'mentor',
          priority: 'P0',
          label: '师徒',
          directed: true
        })
      ],
      budget: 600,
      focusCharacterIds: [master.character_id]
    });
    expect(outcome.rendered).toContain('不得颠倒「玄清」与「沈砚」的师徒方向');
  });
});

describe('renderSubgraph · 预算与降级', () => {
  const focus = node({ name: '沈砚' });

  function buildWideGraph() {
    const nodes = [focus];
    const edges: SubgraphEdge[] = [];
    const specs: Array<[string, string, 'P0' | 'P1' | 'P2' | 'P3']> = [
      ['叶秋', 'romance', 'P0'],
      ['裴烬', 'enemy', 'P1'],
      ['顾行', 'ally', 'P2'],
      ['长老', 'faction', 'P2'],
      ['路人', 'other', 'P3']
    ];
    for (const [name, relationType, priority] of specs) {
      const neighbor = node({
        name,
        identity: `${name}身份很复杂`,
        personality: '冷静沉着、心思缜密、不轻信人、护短记仇、行事果决',
        speech_style: '语气平缓，语速偏慢',
        is_seed: false
      });
      nodes.push(neighbor);
      edges.push(
        edge(focus, neighbor, {
          relation_type: relationType,
          priority,
          label: '关系'
        })
      );
    }
    return { nodes, edges };
  }

  it('四档预算均不超限：300 档触发降级，800 档不降级', () => {
    const wide = buildWideGraph();
    const small = renderSubgraph({
      ...wide,
      budget: 300,
      focusCharacterIds: [focus.character_id]
    });
    expect(small.used).toBeLessThanOrEqual(300);
    expect(small.degraded).toBe(true);
    expect(small.truncated).toBe(true);

    const large = renderSubgraph({
      ...wide,
      budget: 800,
      focusCharacterIds: [focus.character_id]
    });
    expect(large.used).toBeLessThanOrEqual(800);
    expect(large.degraded).toBe(false);
    expect(large.reasons).toEqual([]);
  });

  it('降级按阶梯顺序执行：先去 other，再去 faction/ally', () => {
    const wide = buildWideGraph();
    // 800 档装得下，300 档需降级（预算只能取 300/400/600/800）
    const full = renderSubgraph({ ...wide, budget: 800, focusCharacterIds: [focus.character_id] });
    const firstStep = renderSubgraph({
      ...wide,
      budget: 300,
      focusCharacterIds: [focus.character_id]
    });
    expect(firstStep.used).toBeLessThanOrEqual(300);
    expect(firstStep.applied_steps[0]).toBe('drop_other');
    // 第 1 步只去 other 边，路人的人设卡仍保留
    expect(firstStep.rendered).not.toContain('—[关系]— 路人');
    expect(firstStep.rendered).toContain('路人');
    expect(firstStep.used).toBeLessThan(full.used);
  });

  it('极小预算时走完阶梯：仅剩 focus 人设并标记 budget_exceeded', () => {
    const longTrait = '冷静自持遇事先算后动从不把情绪写在脸上习惯用最短的话解决最复杂的事';
    const huge = node({
      name: '沈砚',
      identity: '青云宗首徒兼北境行军参赞，掌管宗门谍报与粮道调度，深得掌门信任',
      personality: Array.from({ length: 5 }, (_, index) => `性格特征${index + 1}：${longTrait}`).join('、'),
      speech_style: '慢条斯理，句尾常带一点懒散的拖腔，越是生气的时候语速越慢'
    });
    const companion = node({ name: '叶秋', is_seed: false });
    const outcome = renderSubgraph({
      nodes: [huge, companion],
      edges: [edge(huge, companion, { label: '恋人', relation_type: 'romance' })],
      budget: 300,
      focusCharacterIds: [huge.character_id]
    });
    expect(outcome.applied_steps).toContain('focus_only_omitted_relations');
    expect(outcome.rendered).toContain('（关系过多已省略，请仅按人设写作）');
    expect(outcome.reasons).toEqual(['budget_exceeded']);
    expect(outcome.used).toBeGreaterThan(300);
  });

  it('标签加成存在时插入「丢未加分邻居」步，且保护 P0/P1 端点', () => {
    const focusLong = node({
      personality: [
        '冷静自持不形于色，遇事先算后动，从不把情绪写在脸上',
        '护短记仇，凡是伤过自己人的人都会记得清清楚楚',
        '寡言少语，一天说不了几句完整的话，习惯用一个字结束对话',
        '心思缜密，能从一句闲话里推出三层意思再开口',
        '恪守规矩，宗门戒律一条不落地背得下来'
      ].join('、')
    });
    const boosted = node({
      name: '叶秋',
      identity: '药阁弟子兼北境随行医官',
      personality: '冷静沉着、心思缜密、不轻信人',
      speech_style: '语气平缓，语速偏慢',
      is_seed: false
    });
    const plain = node({
      name: '顾行',
      identity: '军中斥候出身的老兵',
      personality: '爽朗直率、口无遮拦、重义气',
      speech_style: '嗓门很大，习惯用短句',
      is_seed: false
    });
    const enemy = node({
      name: '裴烬',
      identity: '敌国暗探首领',
      personality: '阴鸷多疑、睚眦必报、极善伪装',
      speech_style: '说话很轻，尾音拖长',
      is_seed: false
    });
    const outcome = renderSubgraph({
      nodes: [focusLong, boosted, plain, enemy],
      edges: [
        edge(focusLong, boosted, { relation_type: 'romance', priority: 'P0', label: '恋人' }),
        edge(focusLong, plain, { relation_type: 'ally', priority: 'P2', label: '挚友' }),
        edge(focusLong, enemy, { relation_type: 'enemy', priority: 'P1', label: '宿敌' })
      ],
      budget: 300,
      focusCharacterIds: [focusLong.character_id],
      nodeBoost: new Map([
        [boosted.character_id, 50],
        [plain.character_id, 0],
        [enemy.character_id, 0]
      ])
    });
    expect(outcome.applied_steps).toContain('drop_unboosted');
    expect(outcome.rendered).not.toContain('顾行');
    expect(outcome.used).toBeLessThanOrEqual(300);
  });

  it('无标签加成时不执行 drop_unboosted', () => {
    const wide = buildWideGraph();
    const outcome = renderSubgraph({
      ...wide,
      budget: 300,
      focusCharacterIds: [focus.character_id]
    });
    expect(outcome.applied_steps).not.toContain('drop_unboosted');
  });
});

describe('countChars', () => {
  it('中文按字、英文按字符、emoji 按 1 个 code point', () => {
    expect(countChars('沈砚')).toBe(2);
    expect(countChars('abc')).toBe(3);
    expect(countChars('沈砚abc')).toBe(5);
    expect(countChars('🙂')).toBe(1);
  });
});
