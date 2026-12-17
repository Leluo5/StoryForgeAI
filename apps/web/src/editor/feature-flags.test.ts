import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FEATURE_FLAGS,
  parseFlag,
  readAllFeatureFlags,
  readFeatureFlag,
  type FlagStorage,
} from './feature-flags';

function storage(entries: Record<string, string>): FlagStorage {
  return {
    getItem: (key: string): string | null => (key in entries ? entries[key] ?? null : null),
  };
}

describe('parseFlag', () => {
  it('treats on-values as true and off-values as false', () => {
    for (const raw of ['1', 'true', 'yes', 'on', ' TRUE ', 'On']) {
      expect(parseFlag(raw, false)).toBe(true);
    }
    for (const raw of ['0', 'false', 'no', 'off', 'FALSE', 'Off']) {
      expect(parseFlag(raw, true)).toBe(false);
    }
  });

  it('falls back to the default for missing or garbage values', () => {
    expect(parseFlag(null, false)).toBe(false);
    expect(parseFlag('', false)).toBe(false);
    expect(parseFlag('garbage', true)).toBe(true);
  });
});

describe('readFeatureFlag', () => {
  it('reads an explicit on value over the default', () => {
    expect(readFeatureFlag('editor.aiMenu', storage({ 'editor.aiMenu': '1' }))).toBe(true);
    expect(readFeatureFlag('editor.contextMenu', storage({ 'editor.contextMenu': 'false' }))).toBe(false);
  });

  it('uses defaults when the storage has no entry', () => {
    expect(readFeatureFlag('editor.contextMenu', storage({}))).toBe(true);
    expect(readFeatureFlag('editor.aiMenu', storage({}))).toBe(false);
    expect(readFeatureFlag('editor.selectionBar', storage({}))).toBe(false);
    expect(readFeatureFlag('editor.perfDecorations', storage({}))).toBe(true);
    expect(readFeatureFlag('editor.linkage', storage({}))).toBe(true);
    // M3c-5 T08：标签治理开关缺省关（保持旧行为）
    expect(readFeatureFlag('knowledge-tag-v2', storage({}))).toBe(false);
    // M3c-5 T10：生成前知识注入开关缺省关（D18：关时行为与改造前一致）
    expect(readFeatureFlag('knowledge-injection', storage({}))).toBe(false);
    // M3c-5 T13：引用展示开关缺省关（关时不显示引用、删除不预检）
    expect(readFeatureFlag('knowledge-refs', storage({}))).toBe(false);
    // M-Rec-1 T01：智能推荐开关缺省关（recommendation.v1 灰度默认关闭）
    expect(readFeatureFlag('knowledge.recommend', storage({}))).toBe(false);
  });

  it('honors explicit on/off values for the tag governance flag', () => {
    expect(readFeatureFlag('knowledge-tag-v2', storage({ 'knowledge-tag-v2': '1' }))).toBe(true);
    expect(readFeatureFlag('knowledge-tag-v2', storage({ 'knowledge-tag-v2': '0' }))).toBe(false);
  });

  it('honors explicit on/off values for the knowledge injection flag', () => {
    expect(readFeatureFlag('knowledge-injection', storage({ 'knowledge-injection': '1' }))).toBe(true);
    expect(readFeatureFlag('knowledge-injection', storage({ 'knowledge-injection': '0' }))).toBe(false);
  });

  it('honors explicit on/off values for the knowledge references flag', () => {
    expect(readFeatureFlag('knowledge-refs', storage({ 'knowledge-refs': '1' }))).toBe(true);
    expect(readFeatureFlag('knowledge-refs', storage({ 'knowledge-refs': '0' }))).toBe(false);
  });

  it('honors explicit on/off values for the knowledge recommendation flag', () => {
    expect(readFeatureFlag('knowledge.recommend', storage({ 'knowledge.recommend': '1' }))).toBe(true);
    expect(readFeatureFlag('knowledge.recommend', storage({ 'knowledge.recommend': '0' }))).toBe(false);
  });

  it('uses defaults when no storage is available', () => {
    expect(readFeatureFlag('editor.aiMenu', undefined)).toBe(DEFAULT_FEATURE_FLAGS['editor.aiMenu']);
  });
});

describe('readAllFeatureFlags', () => {
  it('reads every flag in a single snapshot', () => {
    const all = readAllFeatureFlags(storage({
      'editor.contextMenu': '1',
      'editor.aiMenu': 'true',
      'editor.selectionBar': '0',
      'editor.perfDecorations': '0',
      'editor.linkage': '0',
    }));
    expect(all).toEqual({
      'editor.contextMenu': true,
      'editor.aiMenu': true,
      'editor.selectionBar': false,
      'editor.perfDecorations': false,
      'editor.linkage': false,
      // M3c-5 T08：标签治理开关默认关
      'knowledge-tag-v2': false,
      // M3c-5 T10：生成前知识注入开关默认关
      'knowledge-injection': false,
      // M3c-5 T13：引用展示开关默认关
      'knowledge-refs': false,
      // M-Rec-1 T01：智能推荐开关默认关（recommendation.v1 灰度）
      'knowledge.recommend': false,
      // M-Ed-5 T01：多页签编辑开关默认关（D08 灰度）
      'editor.multiTab': false,
      // M3c-6 T03：章末钩子开关默认关（plot.hooks 灰度）
      'plot.hooks': false,
      // M3c-6 T08：读者信息差开关默认关（plot.infoGap 灰度）
      'plot.infoGap': false,
      // M3c-6 T12：因果链体检开关默认关（plot.causal 灰度）
      'plot.causal': false,
      // M3c-6 T16：角色弧光开关默认关（character.arc 灰度）
      'character.arc': false,
      // M3c-6 T19：节拍模板开关默认关（plot.template 灰度）
      'plot.template': false,
      // M3c-6 T23：读者反馈开关默认关（reader.feedback 灰度）
      'reader.feedback': false,
      // W17 T06：树可观测性开关默认关（plot.health 灰度）
      'plot.health': false,
      // W17 T08：节点起草开关默认关（plot.nodeDraft 灰度）
      'plot.nodeDraft': false,
      // W18 T04-T05：知识库可扫读开关默认关（knowledge.preview 灰度）
      'knowledge.preview': false,
      // M3c-12 T01：命令面板开关默认关（palette.enabled，G1 前不开）
      'palette.enabled': false,
      // M3c-14 T01–T06：选区强化四开关默认全关（G1–G4 逐片开启）
      'selection.semantic': false,
      'selection.entities': false,
      'selection.granularity': false,
      'selection.discover': false,
      // M-Ed-6 T06：正文批注与知识引用开关默认关（关闭即不建装饰、不请求接口）
      'editor.annotationLayer': false,
    });
  });

  it('M3c-14：选区强化四开关默认关，可逐项开启/关闭（回滚口径）', () => {
    for (const key of ['selection.semantic', 'selection.entities', 'selection.granularity', 'selection.discover'] as const) {
      expect(DEFAULT_FEATURE_FLAGS[key]).toBe(false);
      expect(readAllFeatureFlags(storage({}))[key]).toBe(false);
      expect(readAllFeatureFlags(storage({ [key]: '1' }))[key]).toBe(true);
      expect(readAllFeatureFlags(storage({ [key]: 'off' }))[key]).toBe(false);
    }
    // 逐项独立：只开 semantic 时其它三项仍关
    const onlySemantic = readAllFeatureFlags(storage({ 'selection.semantic': '1' }));
    expect(onlySemantic['selection.entities']).toBe(false);
    expect(onlySemantic['selection.granularity']).toBe(false);
    expect(onlySemantic['selection.discover']).toBe(false);
  });

  it('M3c-12：palette.enabled 默认关，可逐项开启/关闭（回滚口径）', () => {
    expect(DEFAULT_FEATURE_FLAGS['palette.enabled']).toBe(false);
    expect(readAllFeatureFlags(storage({}))['palette.enabled']).toBe(false);
    expect(readAllFeatureFlags(storage({ 'palette.enabled': '1' }))['palette.enabled']).toBe(true);
    expect(readAllFeatureFlags(storage({ 'palette.enabled': 'off' }))['palette.enabled']).toBe(false);
  });

  it('M3c-5 T08：knowledge-tag-v2 默认关，且快照含该 key', () => {
    expect(DEFAULT_FEATURE_FLAGS['knowledge-tag-v2']).toBe(false);
    const all = readAllFeatureFlags(storage({}));
    expect(all['knowledge-tag-v2']).toBe(false);
  });

  it('M3c-5 T10：knowledge-injection 默认关，且快照含该 key', () => {
    expect(DEFAULT_FEATURE_FLAGS['knowledge-injection']).toBe(false);
    const all = readAllFeatureFlags(storage({}));
    expect(all['knowledge-injection']).toBe(false);
    expect(readAllFeatureFlags(storage({ 'knowledge-injection': '1' }))['knowledge-injection']).toBe(true);
  });

  it('M-Rec-1 T01：knowledge.recommend 默认关，且快照含该 key', () => {
    expect(DEFAULT_FEATURE_FLAGS['knowledge.recommend']).toBe(false);
    const all = readAllFeatureFlags(storage({}));
    expect(all['knowledge.recommend']).toBe(false);
    expect(readAllFeatureFlags(storage({ 'knowledge.recommend': '1' }))['knowledge.recommend']).toBe(true);
  });

  it('M-Ed-5 T01：editor.multiTab 默认关（D08），开时行为与单页签一致', () => {
    expect(DEFAULT_FEATURE_FLAGS['editor.multiTab']).toBe(false);
    const all = readAllFeatureFlags(storage({}));
    expect(all['editor.multiTab']).toBe(false);
    expect(readAllFeatureFlags(storage({ 'editor.multiTab': '1' }))['editor.multiTab']).toBe(true);
  });

  it('M3c-6 T03：plot.hooks 默认关，且快照含该 key', () => {
    expect(DEFAULT_FEATURE_FLAGS['plot.hooks']).toBe(false);
    const all = readAllFeatureFlags(storage({}));
    expect(all['plot.hooks']).toBe(false);
    expect(readAllFeatureFlags(storage({ 'plot.hooks': '1' }))['plot.hooks']).toBe(true);
  });

  it('M3c-6 T08：plot.infoGap 默认关，且快照含该 key', () => {
    expect(DEFAULT_FEATURE_FLAGS['plot.infoGap']).toBe(false);
    const all = readAllFeatureFlags(storage({}));
    expect(all['plot.infoGap']).toBe(false);
    expect(readAllFeatureFlags(storage({ 'plot.infoGap': '1' }))['plot.infoGap']).toBe(true);
  });

  it('M3c-6 T12：plot.causal 默认关，且快照含该 key', () => {
    expect(DEFAULT_FEATURE_FLAGS['plot.causal']).toBe(false);
    const all = readAllFeatureFlags(storage({}));
    expect(all['plot.causal']).toBe(false);
    expect(readAllFeatureFlags(storage({ 'plot.causal': '1' }))['plot.causal']).toBe(true);
  });

  it('M3c-6 T16：character.arc 默认关，且快照含该 key', () => {
    expect(DEFAULT_FEATURE_FLAGS['character.arc']).toBe(false);
    const all = readAllFeatureFlags(storage({}));
    expect(all['character.arc']).toBe(false);
    expect(readAllFeatureFlags(storage({ 'character.arc': '1' }))['character.arc']).toBe(true);
  });

  it('M3c-6 T19：plot.template 默认关，且快照含该 key', () => {
    expect(DEFAULT_FEATURE_FLAGS['plot.template']).toBe(false);
    const all = readAllFeatureFlags(storage({}));
    expect(all['plot.template']).toBe(false);
    expect(readAllFeatureFlags(storage({ 'plot.template': '1' }))['plot.template']).toBe(true);
  });

  it('M3c-6 T23：reader.feedback 默认关，且快照含该 key', () => {
    expect(DEFAULT_FEATURE_FLAGS['reader.feedback']).toBe(false);
    const all = readAllFeatureFlags(storage({}));
    expect(all['reader.feedback']).toBe(false);
    expect(readAllFeatureFlags(storage({ 'reader.feedback': '1' }))['reader.feedback']).toBe(true);
  });

  it('W17 T06：plot.health 默认关，且快照含该 key', () => {
    expect(DEFAULT_FEATURE_FLAGS['plot.health']).toBe(false);
    const all = readAllFeatureFlags(storage({}));
    expect(all['plot.health']).toBe(false);
    expect(readAllFeatureFlags(storage({ 'plot.health': '1' }))['plot.health']).toBe(true);
  });

  it('W17 T08：plot.nodeDraft 默认关，且快照含该 key', () => {
    expect(DEFAULT_FEATURE_FLAGS['plot.nodeDraft']).toBe(false);
    const all = readAllFeatureFlags(storage({}));
    expect(all['plot.nodeDraft']).toBe(false);
    expect(readAllFeatureFlags(storage({ 'plot.nodeDraft': '1' }))['plot.nodeDraft']).toBe(true);
  });

  it('M-Ed-6 T06：editor.annotationLayer 默认关，可逐项开关（回滚口径）', () => {
    expect(DEFAULT_FEATURE_FLAGS['editor.annotationLayer']).toBe(false);
    expect(readAllFeatureFlags(storage({}))['editor.annotationLayer']).toBe(false);
    expect(readAllFeatureFlags(storage({ 'editor.annotationLayer': '1' }))['editor.annotationLayer']).toBe(true);
    expect(readAllFeatureFlags(storage({ 'editor.annotationLayer': 'off' }))['editor.annotationLayer']).toBe(false);
  });
});
