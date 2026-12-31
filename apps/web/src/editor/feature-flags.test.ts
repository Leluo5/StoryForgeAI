import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearLocalFeatureFlag,
  DEFAULT_FEATURE_FLAGS,
  hasLocalFeatureFlag,
  parseFlag,
  readAllFeatureFlags,
  readFeatureFlag,
  setLocalFeatureFlag,
  setServerFeatureFlagSnapshot,
  type FeatureFlagKey,
  type FlagStorage,
  type WritableFlagStorage,
} from './feature-flags';

function storage(entries: Record<string, string>): FlagStorage {
  return {
    getItem: (key: string): string | null => (key in entries ? entries[key] ?? null : null),
  };
}

afterEach(() => {
  // 服务端快照是模块级状态：每个用例结束后清空，避免污染既有默认值断言
  setServerFeatureFlagSnapshot(null);
});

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
      'editor.annotationLayer': false,
      'palette.enabled': false,
      // M3c-6 T03：章末钩子开关默认关（plot.hooks 灰度）
      'plot.hooks': false,
      // F6：剧情推衍聊天室开关默认关（plot.chatRoom 灰度）
      'plot.chatRoom': false,
      // M3c-6 T08：读者信息差开关默认关（plot.infoGap 灰度）
      'plot.infoGap': false,
      // M3c-6 T12：因果链体检开关默认关（plot.causal 灰度）
      'plot.causal': false,
      // M3c-6 T16：角色弧光开关默认关（character.arc 灰度）
      'character.arc': false,
      // M4-T8：AI 建图开关默认关（character.map，与后端 CHARACTER_MAP dual 绑定，关闭时无入口、零请求）
      'character.map': false,
      // M3c-6 T19：节拍模板开关默认关（plot.template 灰度）
      'plot.template': false,
      // M3c-6 T23：读者反馈开关默认关（reader.feedback 灰度）
      'reader.feedback': false,
      // W17 T06：树可观测性开关默认关（plot.health 灰度）
      'plot.health': false,
      // W25a：伏笔 / 时间线 / 一致性开关默认关
      'plot.foreshadow': false,
      'plot.timeline': false,
      'plot.consistency': false,
      // W18 T04-T05：知识库可扫读开关默认关（knowledge.preview 灰度）
      'knowledge.preview': false,
      // W21：章节导航六开关默认关
      'nav.health': false,
      'nav.panels': false,
      'nav.search': false,
      'nav.batch': false,
      'nav.meta': false,
      'nav.linkage': false,
      'nav.keyboard': false,
      // W19：工作台六项开关默认关
      'workbench.layout': false,
      'workbench.session': false,
      'workbench.stage': false,
      'workbench.rhythm': false,
      'workbench.import': false,
      'workbench.voice': false,
      // W25b：锚点生命周期 / 草稿来源 / 作品备份开关默认关
      'plot.anchorLifecycle': false,
      'plot.draftTrace': false,
      'work.backup': false,
      // D-1=A：节点起草 / 分叉推衍 / 增量差异合并三项前端对默认关
      'plot.nodeDraft': false,
      'plot.deriveFork': false,
      'plot.diffMerge': false,
      // D-4=A：自动建树草稿抽屉（纯前端键）默认关
      'plot.generationDrafts': false,
      // P4-1：Agent 任务浮窗默认关（与后端 AGENT_TASK_WINDOW dual）
      'agent.taskWindow': false,
      // W22：选区菜单四项独立开关默认关
      'editor.selectionSemantic': false,
      'editor.selectionEntity': false,
      'editor.selectionGranularity': false,
      'editor.selectionDiscoverability': false,
      // W1–W4：正文编辑器增强全部默认关
      'editor.chapterOutline': false,
      'editor.findReplace': false,
      'editor.pasteSanitize': false,
      'editor.consistencyChapter': false,
      'editor.resumePosition': false,
      'editor.sessionStats': false,
      'editor.characterHover': false,
      'editor.readingMode': false,
      'editor.chapterExport': false,
      'editor.paperTheme': false,
      'editor.workReplace': false,
      // M3c-12 T01：命令面板开关默认关（palette.enabled，G1 前不开）
      // R-2：实验功能设置入口默认关
      'settings.experimental': false,
    });
  });

  it('P4-1：agent.taskWindow 默认关，可被服务端生效快照覆盖（dual）', () => {
    expect(DEFAULT_FEATURE_FLAGS['agent.taskWindow']).toBe(false);
    expect(readAllFeatureFlags(storage({}))['agent.taskWindow']).toBe(false);
    expect(readFeatureFlag('agent.taskWindow', storage({ 'agent.taskWindow': '1' }))).toBe(true);
    setServerFeatureFlagSnapshot({ 'agent.taskWindow': true });
    expect(readFeatureFlag('agent.taskWindow', storage({}))).toBe(true);
    setServerFeatureFlagSnapshot(null);
  });

  it('W22：选区菜单四项开关默认全关且快照含全部 key', () => {
    for (const key of [
      'editor.selectionSemantic',
      'editor.selectionEntity',
      'editor.selectionGranularity',
      'editor.selectionDiscoverability'
    ] as const) {
      expect(DEFAULT_FEATURE_FLAGS[key]).toBe(false);
      expect(readAllFeatureFlags(storage({}))[key]).toBe(false);
    }
    expect(readAllFeatureFlags(storage({ 'editor.selectionSemantic': '1' }))['editor.selectionSemantic']).toBe(true);
  });

  it('W21：章节导航开关默认全关且快照含全部 key', () => {
    for (const key of ['nav.health', 'nav.panels', 'nav.search', 'nav.batch', 'nav.meta', 'nav.linkage', 'nav.keyboard'] as const) {
      expect(DEFAULT_FEATURE_FLAGS[key]).toBe(false);
      expect(readAllFeatureFlags(storage({}))[key]).toBe(false);
    }
  });

  it('W19：工作台六项开关默认全关且快照含全部 key', () => {
    for (const key of ['workbench.layout', 'workbench.session', 'workbench.stage', 'workbench.rhythm', 'workbench.import', 'workbench.voice'] as const) {
      expect(DEFAULT_FEATURE_FLAGS[key]).toBe(false);
      expect(readAllFeatureFlags(storage({}))[key]).toBe(false);
    }
    expect(readAllFeatureFlags(storage({ 'workbench.layout': '1' }))['workbench.layout']).toBe(true);
    expect(readAllFeatureFlags(storage({ 'workbench.layout': '1' }))['workbench.session']).toBe(false);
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

  it('M4-T8：character.map 默认关（双端同名 CHARACTER_MAP），开启只影响自身', () => {
    expect(DEFAULT_FEATURE_FLAGS['character.map']).toBe(false);
    const all = readAllFeatureFlags(storage({}));
    expect(all['character.map']).toBe(false);
    expect(readFeatureFlag('character.map', storage({ 'character.map': '1' }))).toBe(true);
    expect(readFeatureFlag('character.map', storage({ 'character.map': '0' }))).toBe(false);
    // 与相邻角色开关互不影响
    expect(readAllFeatureFlags(storage({ 'character.map': '1' }))['character.arc']).toBe(false);
  });

  it('M4-T8：character.map 可被服务端生效快照覆盖（dual 绑定）', () => {
    setServerFeatureFlagSnapshot({ 'character.map': true });
    expect(readFeatureFlag('character.map', storage({}))).toBe(true);
    setServerFeatureFlagSnapshot({ 'character.map': false });
    // 服务端关压过本机开
    expect(readFeatureFlag('character.map', storage({ 'character.map': '1' }))).toBe(false);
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

  it('W25b：三开关默认关，逐个开启只影响自身', () => {
    for (const key of ['plot.anchorLifecycle', 'plot.draftTrace', 'work.backup'] as const) {
      expect(DEFAULT_FEATURE_FLAGS[key]).toBe(false);
      expect(readAllFeatureFlags(storage({}))[key]).toBe(false);
      const enabled = readAllFeatureFlags(storage({ [key]: '1' }));
      expect(enabled[key]).toBe(true);
      expect(Object.values(enabled).filter(Boolean)).toHaveLength(4);
    }
  });

  it('D-1=A：plot.nodeDraft / plot.deriveFork / plot.diffMerge 默认关，逐个开启只影响自身', () => {
    const keys = ['plot.nodeDraft', 'plot.deriveFork', 'plot.diffMerge'] as const;
    for (const key of keys) {
      expect(DEFAULT_FEATURE_FLAGS[key]).toBe(false);
      expect(readAllFeatureFlags(storage({}))[key]).toBe(false);
      expect(readFeatureFlag(key, storage({ [key]: '1' }))).toBe(true);
      expect(readFeatureFlag(key, storage({ [key]: '0' }))).toBe(false);
      // 三个键互相独立：开一个不会带开另外两个
      const enabled = readAllFeatureFlags(storage({ [key]: '1' }));
      expect(enabled[key]).toBe(true);
      for (const other of keys) {
        if (other !== key) expect(enabled[other]).toBe(false);
      }
    }
  });

  it('D-1=A：三个 dual 键可被服务端生效快照覆盖，且不影响 editor.selectionGranularity', () => {
    setServerFeatureFlagSnapshot({ 'plot.nodeDraft': true, 'plot.deriveFork': true, 'plot.diffMerge': true });
    const all = readAllFeatureFlags(storage({ 'editor.selectionGranularity': '1' }));
    expect(all['plot.nodeDraft']).toBe(true);
    expect(all['plot.deriveFork']).toBe(true);
    expect(all['plot.diffMerge']).toBe(true);
    // editor.selectionGranularity 仍只由自身决定（本机开即开，与三个剧情键无联动）
    expect(all['editor.selectionGranularity']).toBe(true);

    setServerFeatureFlagSnapshot({ 'plot.nodeDraft': false });
    const serverOff = readAllFeatureFlags(storage({ 'plot.nodeDraft': '1', 'editor.selectionGranularity': '0' }));
    expect(serverOff['plot.nodeDraft']).toBe(false);
    expect(serverOff['editor.selectionGranularity']).toBe(false);
  });
});

// 运行态开关治理（技术方案 v1.1 §3.3 / §九 F2）：优先级 服务端 > 本机 > 默认。
describe('服务端生效快照优先级', () => {
  it('服务端 > 本机 localStorage > 默认值', () => {
    // 默认关、本机开、服务端关 → 服务端关
    setServerFeatureFlagSnapshot({ 'plot.foreshadow': false });
    expect(readFeatureFlag('plot.foreshadow', storage({ 'plot.foreshadow': '1' }))).toBe(false);

    // 默认关、本机未设置、服务端开 → 开
    setServerFeatureFlagSnapshot({ 'plot.foreshadow': true });
    expect(readFeatureFlag('plot.foreshadow', storage({}))).toBe(true);

    // 默认开、本机关、服务端开 → 开（服务端压过本机）
    setServerFeatureFlagSnapshot({ 'editor.contextMenu': true });
    expect(readFeatureFlag('editor.contextMenu', storage({ 'editor.contextMenu': '0' }))).toBe(true);
  });

  it('清空快照后逐字节回到改造前行为（本机 > 默认）', () => {
    setServerFeatureFlagSnapshot({ 'plot.foreshadow': true });
    expect(readFeatureFlag('plot.foreshadow', storage({}))).toBe(true);

    setServerFeatureFlagSnapshot(null);
    expect(readFeatureFlag('plot.foreshadow', storage({}))).toBe(false);
    expect(readFeatureFlag('plot.foreshadow', storage({ 'plot.foreshadow': '1' }))).toBe(true);
    expect(readFeatureFlag('editor.aiMenu', storage({ 'editor.aiMenu': '1' }))).toBe(true);
  });

  it('快照只覆盖下发的键，其余开关默认值不变', () => {
    setServerFeatureFlagSnapshot({ 'plot.foreshadow': true });
    const all = readAllFeatureFlags(storage({}));
    expect(all['plot.foreshadow']).toBe(true);
    for (const [key, value] of Object.entries(DEFAULT_FEATURE_FLAGS) as [FeatureFlagKey, boolean][]) {
      if (key === 'plot.foreshadow') continue;
      expect(all[key], key).toBe(value);
    }
    // 默认值常量本身不被运行时快照改写
    expect(DEFAULT_FEATURE_FLAGS['plot.foreshadow']).toBe(false);
  });

  it('readAllFeatureFlags 一次快照内同时应用多个服务端键', () => {
    setServerFeatureFlagSnapshot({
      'plot.foreshadow': true,
      'nav.search': true,
      'editor.contextMenu': false,
    });
    const all = readAllFeatureFlags(storage({ 'plot.foreshadow': '0', 'nav.search': '0' }));
    expect(all['plot.foreshadow']).toBe(true);
    expect(all['nav.search']).toBe(true);
    expect(all['editor.contextMenu']).toBe(false);
    // 未下发的键仍回落到默认关
    expect(all['plot.timeline']).toBe(false);
  });
});

// R-2（实验功能设置入口）：设置页「实验功能」分组写本机值的唯一入口；读取优先级（服务端 > 本机 > 默认）不变
describe('本机开关写入', () => {
  function memoryStorage(): WritableFlagStorage & { entries: Map<string, string> } {
    const entries = new Map<string, string>();
    return {
      entries,
      getItem: (key: string): string | null => entries.get(key) ?? null,
      setItem: (key: string, value: string): void => {
        entries.set(key, value);
      },
      removeItem: (key: string): void => {
        entries.delete(key);
      },
    };
  }

  it('setLocalFeatureFlag 写入 1 / 0，readFeatureFlag 按同一字面量读回', () => {
    const store = memoryStorage();
    // 默认关的键：置开读到开；再置关落显式 0
    setLocalFeatureFlag('editor.multiTab', true, store);
    expect(store.entries.get('editor.multiTab')).toBe('1');
    expect(readFeatureFlag('editor.multiTab', store)).toBe(true);
    setLocalFeatureFlag('editor.multiTab', false, store);
    expect(store.entries.get('editor.multiTab')).toBe('0');
    expect(readFeatureFlag('editor.multiTab', store)).toBe(false);
    // 默认开的键：置关读到关
    setLocalFeatureFlag('editor.contextMenu', false, store);
    expect(readFeatureFlag('editor.contextMenu', store)).toBe(false);
  });

  it('clearLocalFeatureFlag 清除本机值后回到默认值，hasLocalFeatureFlag 随之为 false', () => {
    const store = memoryStorage();
    expect(hasLocalFeatureFlag('editor.multiTab', store)).toBe(false);
    setLocalFeatureFlag('editor.multiTab', true, store);
    expect(hasLocalFeatureFlag('editor.multiTab', store)).toBe(true);
    clearLocalFeatureFlag('editor.multiTab', store);
    expect(store.entries.has('editor.multiTab')).toBe(false);
    expect(hasLocalFeatureFlag('editor.multiTab', store)).toBe(false);
    expect(readFeatureFlag('editor.multiTab', store)).toBe(false);
    // 默认开的键同理：清除后回到默认开
    setLocalFeatureFlag('editor.contextMenu', false, store);
    clearLocalFeatureFlag('editor.contextMenu', store);
    expect(readFeatureFlag('editor.contextMenu', store)).toBe(true);
  });

  it('dual 键有服务端快照时本机写入不改变读取结果（服务端 > 本机）', () => {
    const store = memoryStorage();
    setServerFeatureFlagSnapshot({ 'settings.experimental': false });
    setLocalFeatureFlag('settings.experimental', true, store);
    // 写入本身落在存储里，但读取被服务端快照压过
    expect(store.entries.get('settings.experimental')).toBe('1');
    expect(readFeatureFlag('settings.experimental', store)).toBe(false);
    expect(readAllFeatureFlags(store)['settings.experimental']).toBe(false);
    // 快照清空后本机值才生效
    setServerFeatureFlagSnapshot(null);
    expect(readFeatureFlag('settings.experimental', store)).toBe(true);
  });

  it('无可用存储时写入 / 清除为空操作且不抛错', () => {
    vi.stubGlobal('localStorage', undefined);
    try {
      expect(() => setLocalFeatureFlag('editor.multiTab', true)).not.toThrow();
      expect(() => clearLocalFeatureFlag('editor.multiTab')).not.toThrow();
      expect(hasLocalFeatureFlag('editor.multiTab')).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
