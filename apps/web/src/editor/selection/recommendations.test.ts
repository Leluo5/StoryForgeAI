import { describe, expect, it } from 'vitest';
import type { SelectionRecommendation } from '@storyforge/contracts';
import { isRecommendedCommand, recommendationForMenu, recommendedCommandIds } from './recommendations';

const base: SelectionRecommendation = {
  type: 'dialogue',
  confidence: 0.9,
  character_ids: [],
  knowledge_entry_ids: [],
  passed_threshold: true,
  skipped: false
};

describe('W22 推荐动作映射', () => {
  it('对话 → 改语气 / 加潜台词；描写 → 补五感 / 提速；跨段 → 拆分 / 合并', () => {
    expect(recommendedCommandIds(base)).toEqual(['ai.tone', 'ai.subtext']);
    expect(recommendedCommandIds({ ...base, type: 'description' })).toEqual(['ai.sensory', 'ai.pace']);
    expect(recommendedCommandIds({ ...base, type: 'crossBlock' })).toEqual([
      'edit.splitParagraph',
      'edit.mergeParagraphs'
    ]);
  });

  it('实体命中优先：人名 → 打开角色卡 / 查关系；设定词 → 查看设定 / 加入生成', () => {
    expect(recommendedCommandIds({ ...base, type: 'name', character_ids: [crypto.randomUUID()] })).toEqual([
      'character.card',
      'character.relations'
    ]);
    expect(
      recommendedCommandIds({ ...base, type: 'setting', knowledge_entry_ids: [crypto.randomUUID()] })
    ).toEqual(['knowledge.lookup', 'knowledge.inject']);
  });

  it('未开启 / 大选区跳过 / 未过阈值都不插推荐', () => {
    expect(recommendedCommandIds(undefined)).toEqual([]);
    expect(recommendedCommandIds({ ...base, skipped: true })).toEqual([]);
    expect(recommendedCommandIds({ ...base, passed_threshold: false })).toEqual([]);
  });

  it('isRecommendedCommand 与映射同源', () => {
    const ctx = {
      recommendation: base
    } as unknown as Parameters<typeof isRecommendedCommand>[0];
    expect(isRecommendedCommand(ctx, 'ai.tone')).toBe(true);
    expect(isRecommendedCommand(ctx, 'ai.polish')).toBe(false);
  });

  it('开关灰度：都关不计算；只开实体保留实体命中；只开语义不插实体动作', () => {
    const characterId = crypto.randomUUID();
    const entityArgs = {
      text: '林晚',
      blockCount: 1,
      characters: [
        {
          id: characterId,
          name: '林晚',
          identity: '主角',
          aliases: [],
          last_appearance: null
        }
      ],
      knowledge: []
    };
    expect(recommendationForMenu(entityArgs, { semantic: false, entity: false })).toBeUndefined();

    const entityOnly = recommendationForMenu(entityArgs, { semantic: false, entity: true })!;
    expect(entityOnly.character_ids).toEqual([characterId]);
    expect(entityOnly.passed_threshold).toBe(true);

    const semanticOnly = recommendationForMenu(entityArgs, { semantic: true, entity: false })!;
    expect(semanticOnly.character_ids).toEqual([]);
    expect(semanticOnly.passed_threshold).toBe(false);
  });
});
