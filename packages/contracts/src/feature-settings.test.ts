import { describe, expect, it } from 'vitest';
import {
  CONTRACT_LOCKED_KEYS,
  FEATURE_SETTINGS,
  FEATURE_SETTING_CATEGORIES,
  FEATURE_SETTING_CATEGORY_COUNTS,
  FEATURE_SETTING_CATEGORY_LABELS,
  FEATURE_SETTING_COUNTS,
  assertFeatureSettingRegistry,
  getFeatureSettingDefinition,
  validateFeatureSettingRegistry,
  type FeatureSettingDefinition,
  type FeatureSettingLevel
} from './feature-settings';

const registry = FEATURE_SETTINGS as readonly FeatureSettingDefinition[];

const cloneRegistry = (): FeatureSettingDefinition[] =>
  JSON.parse(JSON.stringify(FEATURE_SETTINGS)) as FeatureSettingDefinition[];

const find = (key: string): FeatureSettingDefinition => {
  const definition = registry.find((item) => item.key === key);
  if (!definition) throw new Error(`缺少注册项：${key}`);
  return definition;
};

const countByLevel = (level: FeatureSettingLevel): number =>
  registry.filter((item) => item.level === level).length;

describe('功能设置注册表：数量与分类', () => {
  it('共 65 项，7 基础 + 26 高级 + 32 锁定', () => {
    expect(registry).toHaveLength(FEATURE_SETTING_COUNTS.total);
    expect(countByLevel('basic')).toBe(7);
    expect(countByLevel('advanced')).toBe(26);
    expect(countByLevel('locked')).toBe(32);
  });

  it('分类分布与设计稿 §2.4 一致', () => {
    for (const category of FEATURE_SETTING_CATEGORIES) {
      const count = registry.filter((item) => item.category === category).length;
      expect(count, `${category} 数量`).toBe(FEATURE_SETTING_CATEGORY_COUNTS[category]);
      expect(FEATURE_SETTING_CATEGORY_LABELS[category]).toBeTruthy();
    }
  });

  it('键名唯一且符合「域.名称」规范', () => {
    const keys = registry.map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) {
      expect(key).toMatch(/^[a-z][a-z0-9_]*\.[a-z0-9_]+$/);
    }
  });

  it('每项都有中文名、影响、后果与来源', () => {
    for (const item of registry) {
      expect(item.label.trim(), `${item.key} label`).not.toBe('');
      expect(item.description.trim(), `${item.key} description`).not.toBe('');
      expect(item.impact.trim(), `${item.key} impact`).not.toBe('');
      expect(item.source.trim(), `${item.key} source`).not.toBe('');
    }
  });
});

describe('功能设置注册表：等级与运行时状态', () => {
  it('基础 7 项与设计稿完全一致且已接入运行时', () => {
    const basicKeys = registry
      .filter((item) => item.level === 'basic')
      .map((item) => item.key)
      .sort();
    expect(basicKeys).toEqual(
      [
        'interface.knowledge_drawer_default_width',
        'interface.knowledge_search_debounce_ms',
        'interface.reduce_motion',
        'interface.sidebar_default_expanded',
        'interface.toast_duration_ms',
        'writing.autosave_delay_ms',
        'writing.knowledge_page_size'
      ].sort()
    );
    expect(registry.filter((item) => item.level === 'basic').every((item) => item.runtime_state === 'active')).toBe(
      true
    );
  });

  it('高级 26 项按分类计数正确，且已接线项与待接线项可区分', () => {
    const advanced = registry.filter((item) => item.level === 'advanced');
    expect(advanced).toHaveLength(26);
    // P1 已全部接线并改 active：写作批次 4 项 + 后端批次 6 项 + 前端界面批次 10 项 + 知识库作者上下文批次 6 项
    const wired = advanced.filter((item) => item.runtime_state === 'active').map((item) => item.key).sort();
    expect(wired).toEqual([
      'ai.agent_version_max',
      'character.avatar_max_mb',
      'character.import_max_mb',
      'character.list_default_limit',
      'character.list_max_limit',
      'interface.agent_page_size',
      'interface.ai_task_page_size',
      'interface.character_zoom_max',
      'interface.knowledge_list_limit',
      'knowledge.chunk_size',
      'knowledge.chunk_threshold',
      'knowledge.confidence_auto_threshold',
      'knowledge.confidence_confirm_threshold',
      'knowledge.link_similarity_threshold',
      'knowledge.structure_similarity_threshold',
      'knowledge.upload_max_mb',
      'plot.collab_max_citations',
      'plot.derivation_preview_poll_limit',
      'plot.generation_preview_poll_limit',
      'plot.zoom_max',
      'writing.continue_before_limit',
      'writing.entry_text_max',
      'writing.outline_summary_max',
      'writing.prompt_budget_chars',
      'writing.selection_max_candidates',
      'writing.selection_max_chars'
    ]);
    expect(advanced.filter((item) => item.runtime_state === 'pending_wire')).toHaveLength(0);
    const byCategory = Object.fromEntries(
      FEATURE_SETTING_CATEGORIES.map((category) => [
        category,
        advanced.filter((item) => item.category === category).length
      ])
    );
    expect(byCategory).toEqual({ writing: 6, knowledge: 7, character: 4, plot: 4, ai: 1, interface: 4 });
  });

  it('锁定 32 项只读展示并带锁定原因', () => {
    const locked = registry.filter((item) => item.level === 'locked');
    expect(locked).toHaveLength(32);
    expect(locked.every((item) => item.runtime_state === 'display_only')).toBe(true);
    expect(locked.every((item) => item.lock_reason !== undefined)).toBe(true);
    expect(registry.filter((item) => item.level !== 'locked').every((item) => item.lock_reason === undefined)).toBe(
      true
    );
  });

  it('当前没有废弃项', () => {
    expect(registry.filter((item) => item.deprecated === true)).toHaveLength(0);
  });

  it('前端界面批次 10 项已接线，默认值与原硬编码常量一致', () => {
    // W28 P1 前端批次：默认值即接线前的界面常量，保证无覆盖时行为不变
    const expectedDefaults: Record<string, number> = {
      'character.import_max_mb': 5,
      'interface.agent_page_size': 10,
      'interface.ai_task_page_size': 50,
      'interface.character_zoom_max': 2,
      'interface.knowledge_list_limit': 50,
      'plot.derivation_preview_poll_limit': 40,
      'plot.generation_preview_poll_limit': 30,
      'plot.zoom_max': 2,
      'writing.entry_text_max': 20000,
      'writing.outline_summary_max': 20000
    };
    for (const [key, value] of Object.entries(expectedDefaults)) {
      const definition = find(key);
      expect(definition.runtime_state, key).toBe('active');
      expect(definition.source_kind, key).toBe('ui');
      expect(definition.default, key).toBe(value);
    }
  });
});

describe('功能设置注册表：契约项与硬顶', () => {
  it('6 个契约锁定项全部锁定且带 contract_max', () => {
    expect(CONTRACT_LOCKED_KEYS).toHaveLength(6);
    for (const key of CONTRACT_LOCKED_KEYS) {
      const definition = find(key);
      expect(definition.level, key).toBe('locked');
      expect(definition.source_kind, key).toBe('contract');
      expect(definition.contract_max, key).toBeTypeOf('number');
      expect(definition.contract_max, key).toBe(definition.default);
    }
  });

  it('所有契约来源项必须锁定，高级项不得有 contract_max', () => {
    expect(registry.filter((item) => item.source_kind === 'contract').every((item) => item.level === 'locked')).toBe(
      true
    );
    expect(registry.filter((item) => item.level === 'advanced').every((item) => item.contract_max === undefined)).toBe(
      true
    );
  });

  it('容量硬顶仅 5 项，且 default ≤ hard_max ≤ max', () => {
    const withHardMax = registry.filter((item) => item.hard_max !== undefined);
    expect(
      Object.fromEntries(withHardMax.map((item) => [item.key, item.hard_max]))
    ).toEqual({
      'knowledge.upload_max_mb': 200,
      'character.list_max_limit': 2000,
      'character.avatar_max_mb': 10,
      'ai.agent_version_max': 500,
      'knowledge.chunk_size': 16000
    });
    for (const item of withHardMax) {
      expect(item.type, item.key).toBe('number');
      expect(item.level, item.key).toBe('advanced');
      expect(item.max, item.key).toBeTypeOf('number');
      expect(item.default as number).toBeLessThanOrEqual(item.hard_max as number);
      expect(item.hard_max as number).toBeLessThanOrEqual(item.max as number);
    }
  });
});

describe('功能设置注册表：取值约束', () => {
  it('数字默认值落在 min/max 之间，布尔/字符串不带区间', () => {
    for (const item of registry) {
      if (item.type === 'number') {
        expect(typeof item.default, item.key).toBe('number');
        expect(item.min, item.key).toBeTypeOf('number');
        expect(item.max, item.key).toBeTypeOf('number');
        expect(item.default as number).toBeGreaterThanOrEqual(item.min as number);
        expect(item.default as number).toBeLessThanOrEqual(item.max as number);
      } else {
        expect(typeof item.default, item.key).toBe(item.type === 'boolean' ? 'boolean' : 'string');
        expect(item.min, item.key).toBeUndefined();
        expect(item.max, item.key).toBeUndefined();
      }
    }
  });

  it('成对约束成立：列表上限 ≥ 默认值，自动采纳阈值 > 待确认阈值', () => {
    expect(find('character.list_max_limit').default as number).toBeGreaterThanOrEqual(
      find('character.list_default_limit').default as number
    );
    expect(find('knowledge.confidence_auto_threshold').default as number).toBeGreaterThan(
      find('knowledge.confidence_confirm_threshold').default as number
    );
  });

  it('关键默认值与设计稿现值一致', () => {
    expect(find('writing.autosave_delay_ms').default).toBe(300);
    expect(find('writing.knowledge_page_size').default).toBe(20);
    expect(find('interface.knowledge_drawer_default_width').default).toBe(380);
    expect(find('interface.toast_duration_ms').default).toBe(2200);
    expect(find('knowledge.upload_max_mb').default).toBe(20);
    expect(find('character.list_default_limit').default).toBe(200);
    expect(find('plot.collab_max_citations').default).toBe(8);
    expect(find('ai.agent_version_max').default).toBe(50);
  });
});

describe('功能设置注册表：不变量校验', () => {
  it('随包注册表通过校验且可启动断言', () => {
    expect(validateFeatureSettingRegistry()).toEqual([]);
    expect(() => assertFeatureSettingRegistry()).not.toThrow();
  });

  it('能发现键名重复与数量漂移', () => {
    const duplicated = cloneRegistry();
    duplicated[1] = { ...duplicated[1], key: duplicated[0].key };
    expect(validateFeatureSettingRegistry(duplicated)).toContain(`键名重复：${duplicated[0].key}`);

    expect(validateFeatureSettingRegistry(registry.slice(0, 64))).not.toHaveLength(0);
  });

  it('能发现高级项带 contract_max 与硬顶越界', () => {
    const withContractMax = cloneRegistry().map((item) =>
      item.key === 'writing.selection_max_chars' ? { ...item, contract_max: 4000 } : item
    );
    expect(validateFeatureSettingRegistry(withContractMax)).toContain(
      '高级项不得有 contract_max：writing.selection_max_chars'
    );

    const brokenHardMax = cloneRegistry().map((item) =>
      item.key === 'knowledge.chunk_size' ? { ...item, hard_max: 20000 } : item
    );
    expect(validateFeatureSettingRegistry(brokenHardMax)).toContain(
      'hard_max 大于 max：knowledge.chunk_size'
    );
  });

  it('能发现契约项未锁定与成对约束被破坏', () => {
    const unlockedContract = cloneRegistry().map((item) =>
      item.key === 'character.alias_max' ? { ...item, level: 'advanced' as const } : item
    );
    expect(validateFeatureSettingRegistry(unlockedContract)).toContain('契约项必须锁定：character.alias_max');

    const brokenPair = cloneRegistry().map((item) =>
      item.key === 'knowledge.confidence_confirm_threshold' ? { ...item, default: 0.9 } : item
    );
    expect(validateFeatureSettingRegistry(brokenPair)).toContain('自动采纳阈值必须大于待确认阈值');
  });

  it('按 key 查定义，未知键返回 undefined', () => {
    expect(getFeatureSettingDefinition('writing.autosave_delay_ms')?.label).toBe('自动保存延迟');
    expect(getFeatureSettingDefinition('writing.not_exist')).toBeUndefined();
  });
});
