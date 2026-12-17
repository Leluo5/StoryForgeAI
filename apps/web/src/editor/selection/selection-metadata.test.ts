import { describe, expect, it } from 'vitest';
import type { EntityMatch } from '../types';
import {
  ENTITY_CONFIDENCE_THRESHOLD,
  buildSelectionMetadata,
  confidenceBucket,
  isOversizeSelection,
} from './selection-metadata';

// ───────────── M3c-14 T02：元数据构建与开关隔离（SEL-02/SEL-04/SEL-05） ─────────────

const DIALOGUE = '“你来了。”他说，“坐吧。”';
const DESCRIPTION = '夜色沉沉，风从窗缝钻进来，带着湿冷的气息。';

function entity(overrides: Partial<EntityMatch> = {}): EntityMatch {
  return {
    id: 'char-1',
    kind: 'character',
    name: '沈砚',
    subtitle: '军师',
    confidence: 0.95,
    matchedBy: 'exact',
    ...overrides,
  };
}

describe('buildSelectionMetadata', () => {
  it('两个开关都关时返回 undefined（菜单与 M-Ed-1/2 现状一致，SEL-04）', () => {
    expect(buildSelectionMetadata({ text: DIALOGUE, flags: { semantic: false, entities: false } })).toBeUndefined();
  });

  it('语义化开启：对话 → 类型 + AI 组两条推荐', () => {
    const metadata = buildSelectionMetadata({ text: DIALOGUE, flags: { semantic: true, entities: false } });
    expect(metadata?.kind).toBe('dialogue');
    expect(metadata?.confidence).toBeGreaterThanOrEqual(0.6);
    expect(metadata?.recommendations).toEqual(['selection.tone', 'selection.subtext']);
    expect(metadata?.entities).toEqual([]);
  });

  it('语义化开启：描写段 → 补五感 + 收束（每组 ≤2）', () => {
    const metadata = buildSelectionMetadata({ text: DESCRIPTION, flags: { semantic: true, entities: false } });
    expect(metadata?.kind).toBe('description');
    expect(metadata?.recommendations).toEqual(['selection.senses', 'selection.tighten']);
  });

  it('语义化开启：跨段 → 编辑组拆分/合并', () => {
    const metadata = buildSelectionMetadata({ text: '一\n二\n三', flags: { semantic: true, entities: false } });
    expect(metadata?.kind).toBe('cross-block');
    expect(metadata?.recommendations).toEqual(['selection.splitBlocks', 'selection.mergeBlocks']);
  });

  it('实体联动开启：人名命中 → 角色动作（不依赖语义化开关）', () => {
    const metadata = buildSelectionMetadata({
      text: '沈砚',
      flags: { semantic: false, entities: true },
      entityMatches: [entity()],
    });
    expect(metadata?.kind).toBeNull();
    expect(metadata?.recommendations).toEqual(['character.openCard', 'character.relations']);
    expect(metadata?.entities).toHaveLength(1);
  });

  it('实体联动开启：设定命中 → 知识动作', () => {
    const metadata = buildSelectionMetadata({
      text: '玄天剑宗',
      flags: { semantic: false, entities: true },
      entityMatches: [{ id: 'entry-1', kind: 'setting', name: '玄天剑宗', confidence: 0.85, matchedBy: 'alias' }],
    });
    expect(metadata?.recommendations).toEqual(['knowledge.lookup', 'knowledge.useInGeneration']);
  });

  it('实体联动关闭：不消费实体匹配（SEL-05 未命中不出现）', () => {
    const metadata = buildSelectionMetadata({
      text: '沈砚',
      flags: { semantic: true, entities: false },
      entityMatches: [entity()],
    });
    expect(metadata?.entities).toEqual([]);
    expect(metadata?.recommendations).not.toContain('character.openCard');
  });

  it('置信度 <0.7 的实体不展示动作，但仍可作为分类信号（≥0.6）', () => {
    const weak = entity({ confidence: 0.65, matchedBy: 'prefix' });
    const metadata = buildSelectionMetadata({
      text: '沈砚',
      flags: { semantic: true, entities: true },
      entityMatches: [weak],
    });
    expect(metadata?.entities).toEqual([]);
    expect(metadata?.recommendations).not.toContain('character.openCard');
    expect(metadata?.kind).toBe('character-name');
  });

  it('语义化 + 实体同时开启时推荐去重（角色动作只出现一次）', () => {
    const metadata = buildSelectionMetadata({
      text: '沈砚',
      flags: { semantic: true, entities: true },
      entityMatches: [entity()],
    });
    expect(metadata?.recommendations.filter((id) => id === 'character.openCard')).toHaveLength(1);
  });

  it('>5,000 字跳过分类但仍保留实体动作', () => {
    const huge = `${'风冷光暗'.repeat(1300)}沈砚`;
    expect(isOversizeSelection(huge)).toBe(true);
    const metadata = buildSelectionMetadata({
      text: huge,
      flags: { semantic: true, entities: true },
      entityMatches: [entity()],
    });
    expect(metadata?.kind).toBeNull();
    expect(metadata?.recommendations).toEqual(['character.openCard', 'character.relations']);
  });

  it('实体候选最多消费 3 条', () => {
    const matches = [1, 2, 3, 4].map((index) => entity({ id: `char-${index}` }));
    const metadata = buildSelectionMetadata({ text: '沈砚', flags: { semantic: false, entities: true }, entityMatches: matches });
    expect(metadata?.entities).toHaveLength(3);
  });
});

describe('辅助函数', () => {
  it('置信度分桶（埋点 selection_kind 用）', () => {
    expect(confidenceBucket(0.6)).toBe('low');
    expect(confidenceBucket(0.8)).toBe('mid');
    expect(confidenceBucket(0.95)).toBe('high');
    expect(ENTITY_CONFIDENCE_THRESHOLD).toBe(0.7);
  });

  it('大选区判定阈值 5,000 字', () => {
    expect(isOversizeSelection('字'.repeat(5000))).toBe(false);
    expect(isOversizeSelection('字'.repeat(5001))).toBe(true);
  });
});
