import { describe, expect, it } from 'vitest';
import {
  buildProfileCard,
  FOCUS_CARD_MAX_CHARS,
  NORMAL_CARD_MAX_CHARS,
  PROFILE_CARD_TEMPLATE_VERSION,
  type ProfileCardInput,
  type ProfileCardRelation
} from './profile-card.template';

const RELATIONS: ProfileCardRelation[] = [
  { id: 'r1', label: '师徒', targetName: '陈墨', priority: 3 },
  { id: 'r2', label: '宿敌', targetName: '贺兰策', priority: 2 },
  { id: 'r3', label: '挚友', targetName: '沈青', priority: 1 }
];

function input(overrides: Partial<ProfileCardInput> = {}): ProfileCardInput {
  return {
    name: '林远',
    identity: '青云城少年',
    personality: '隐忍、护短',
    currentState: '刚入城',
    relations: RELATIONS,
    speechStyle: '短句为主',
    arcStage: '起点',
    ...overrides
  };
}

describe('buildProfileCard', () => {
  it('生成普通卡四项字段', () => {
    const card = buildProfileCard(input());
    expect(card.content).toBe('林远｜青云城少年｜状态：刚入城｜关系：师徒→陈墨、宿敌→贺兰策');
    expect(card.meta.variant).toBe('normal');
    expect(card.meta.length).toBeLessThanOrEqual(NORMAL_CARD_MAX_CHARS);
    expect(card.meta.fields_used).toEqual(['name', 'identity', 'current_state', 'relations']);
    expect(card.meta.templateVersion).toBe(PROFILE_CARD_TEMPLATE_VERSION);
    expect(card.cardVersion).toMatch(/^[0-9a-f]{32}$/);
  });

  it('焦点卡追加语气与当前弧光，关系最多 3 条', () => {
    const card = buildProfileCard(input(), 'focus');
    expect(card.content).toContain('语气：短句为主');
    expect(card.content).toContain('弧光：起点');
    expect(card.content).toContain('挚友→沈青');
    expect(card.meta.variant).toBe('focus');
    expect(card.meta.relation_ids).toEqual(['r1', 'r2', 'r3']);
  });

  it('普通卡最多带 2 条关系', () => {
    const card = buildProfileCard(input());
    expect(card.content).toContain('师徒→陈墨');
    expect(card.content).toContain('宿敌→贺兰策');
    expect(card.content).not.toContain('挚友→沈青');
  });

  it('空可选字段整段省略', () => {
    const card = buildProfileCard({
      name: '林远',
      identity: null,
      personality: '',
      currentState: null,
      relations: []
    });
    expect(card.content).toBe('林远');
    expect(card.meta.fields_used).toEqual(['name']);
  });

  it('identity 缺失时用 personality 前 40 字兜底', () => {
    const card = buildProfileCard({
      name: '林远',
      identity: null,
      personality: '隐忍、护短、对认定的人极度护短',
      relations: []
    });
    expect(card.content).toContain('隐忍、护短、对认定的人极度护短');
  });

  it('同输入版本稳定，顺序不影响关系版本', () => {
    const a = buildProfileCard(input());
    const b = buildProfileCard(input({ relations: [...RELATIONS].reverse() }));
    expect(a.cardVersion).toBe(b.cardVersion);
    expect(a.content).toBe(b.content);
  });

  it('当前状态、变体、关系变化会改变版本', () => {
    const base = buildProfileCard(input());
    const stateChanged = buildProfileCard(input({ currentState: '已入城' }));
    const focus = buildProfileCard(input(), 'focus');
    const relationChanged = buildProfileCard(
      input({ relations: [{ id: 'r1', label: '师徒', targetName: '陈墨', priority: 3 }] })
    );
    expect(stateChanged.cardVersion).not.toBe(base.cardVersion);
    expect(focus.cardVersion).not.toBe(base.cardVersion);
    expect(relationChanged.cardVersion).not.toBe(base.cardVersion);
  });

  it('普通卡超长时按优先级移除并记录截断字段', () => {
    const card = buildProfileCard(
      input({
        identity: '很长的设定'.repeat(30),
        currentState: '很长的状态'.repeat(30),
        relations: [
          { id: 'r1', label: '很长的关系称谓'.repeat(10), targetName: '很长的名字'.repeat(10) }
        ]
      })
    );
    expect(card.meta.length).toBeLessThanOrEqual(NORMAL_CARD_MAX_CHARS);
    expect(card.meta.truncated_fields.length).toBeGreaterThan(0);
  });

  it('焦点卡不超过 200 字', () => {
    const card = buildProfileCard(
      input({
        identity: '很长的设定'.repeat(40),
        currentState: '很长的状态'.repeat(40),
        relations: RELATIONS,
        speechStyle: '很长的语气'.repeat(30),
        arcStage: '很长的弧光'.repeat(30)
      }),
      'focus'
    );
    expect(card.meta.length).toBeLessThanOrEqual(FOCUS_CARD_MAX_CHARS);
  });

  it('只有超长名称时截断名称并记录', () => {
    const card = buildProfileCard({
      name: '名'.repeat(NORMAL_CARD_MAX_CHARS + 20),
      identity: null,
      personality: '',
      relations: []
    });
    expect(card.meta.length).toBeLessThanOrEqual(NORMAL_CARD_MAX_CHARS);
    expect(card.meta.truncated_fields).toContain('name');
  });

  // RC-2 预算算例：卡片段总预算按单卡上限累加
  // 6 人算例：焦点 1 × 200 + 普通 5 × 120 ≤ 800；4 人算例：焦点 1 × 200 + 普通 3 × 120 ≤ 600
  it.each([
    ['6 人算例（1 焦点 + 5 普通）', 1, 5, 200 * 1 + 120 * 5],
    ['4 人算例（1 焦点 + 3 普通）', 1, 3, 200 * 1 + 120 * 3]
  ])('卡片段总预算：%s', (_label, focusCount, normalCount, budget) => {
    const focusTotal = Array.from({ length: focusCount }, () =>
      buildProfileCard(
        input({ identity: '很长的设定'.repeat(40), currentState: '很长的状态'.repeat(40), relations: RELATIONS }),
        'focus'
      ).meta.length
    ).reduce((a, b) => a + b, 0);
    const normalTotal = Array.from({ length: normalCount }, () =>
      buildProfileCard(
        input({ identity: '很长的设定'.repeat(30), currentState: '很长的状态'.repeat(30), relations: RELATIONS })
      ).meta.length
    ).reduce((a, b) => a + b, 0);
    expect(focusTotal + normalTotal).toBeLessThanOrEqual(budget);
  });
});