import { describe, expect, it } from 'vitest';
import { FEATURE_SETTING_COUNTS, type FeatureSettingDefinition } from '@storyforge/contracts';
import {
  buildFeatureSettingsSnapshot,
  clampFeatureSettingValue,
  diffFeatureSettingOverrides,
  findFeatureSettingPairViolation,
  isFeatureSettingValueValid,
  validateFeatureSettingPatch
} from './feature-settings.logic';

// W28 T03 功能设置纯逻辑单测（技术方案 v0.2 §3.2 / §5.2 / §6.1）：
// 合并（默认 + 覆盖）、脏值忽略、hard_max 钳制、写入校验与成对约束、审计变更计算。

const capacityDefinition: FeatureSettingDefinition = {
  key: 'knowledge.upload_max_mb',
  category: 'knowledge',
  label: '知识库上传文件上限',
  description: '单个知识文件上传上限',
  impact: '调大增加解析内存与超时风险',
  type: 'number',
  default: 20,
  min: 1,
  max: 200,
  unit: 'MB',
  level: 'advanced',
  source_kind: 'service',
  hard_max: 200,
  runtime_state: 'active',
  source: 'apps/api/src/knowledge/upload.parser.ts'
};

describe('buildFeatureSettingsSnapshot', () => {
  it('无覆盖时返回 65 项默认值与空覆盖', () => {
    const snapshot = buildFeatureSettingsSnapshot({});
    expect(snapshot.categories).toHaveLength(6);
    expect(Object.keys(snapshot.values)).toHaveLength(FEATURE_SETTING_COUNTS.total);
    expect(snapshot.overrides).toEqual({});
    expect(snapshot.values['writing.autosave_delay_ms']).toBe(300);
    expect(snapshot.categories.flatMap((category) => category.items)).toHaveLength(FEATURE_SETTING_COUNTS.total);
  });

  it('只认 active 键的覆盖，未接线键继续用默认值', () => {
    const snapshot = buildFeatureSettingsSnapshot({
      'writing.autosave_delay_ms': 500,
      'knowledge.link_similarity_threshold': 0.5,
      'character.alias_max': 3
    });
    expect(snapshot.values['writing.autosave_delay_ms']).toBe(500);
    expect(snapshot.overrides['writing.autosave_delay_ms']).toBe(500);
    // 高级（pending_wire）与锁定（display_only）都不读取覆盖
    expect(snapshot.values['knowledge.link_similarity_threshold']).toBe(0.15);
    expect(snapshot.overrides['knowledge.link_similarity_threshold']).toBeUndefined();
    expect(snapshot.values['character.alias_max']).toBe(10);
    expect(snapshot.overrides['character.alias_max']).toBeUndefined();
  });

  it('忽略未知键与类型/范围非法的覆盖值', () => {
    const snapshot = buildFeatureSettingsSnapshot({
      'writing.not_exist': 1,
      'writing.autosave_delay_ms': 999999,
      'interface.reduce_motion': 'yes',
      'interface.sidebar_default_expanded': true
    });
    expect(snapshot.values['writing.autosave_delay_ms']).toBe(300);
    expect(snapshot.values['interface.reduce_motion']).toBe(false);
    expect(snapshot.values['interface.sidebar_default_expanded']).toBe(true);
    expect(snapshot.overrides['writing.not_exist']).toBeUndefined();
  });

  it('覆盖值超过 hard_max 时按硬顶钳制', () => {
    const snapshot = buildFeatureSettingsSnapshot({ 'writing.autosave_delay_ms': 500 });
    expect(snapshot.overrides['writing.autosave_delay_ms']).toBe(500);
    // 硬顶逻辑由纯函数直接覆盖（当前 P0 无 active 的容量键）
    expect(clampFeatureSettingValue(capacityDefinition, 500)).toBe(200);
    expect(clampFeatureSettingValue(capacityDefinition, 20)).toBe(20);
  });
});

describe('validateFeatureSettingPatch', () => {
  it('接受基础键合法值并返回规范化结果', () => {
    const result = validateFeatureSettingPatch(
      { 'writing.autosave_delay_ms': 800, 'interface.reduce_motion': true },
      { advanced: false }
    );
    expect(result).toEqual({ ok: true, normalized: { 'writing.autosave_delay_ms': 800, 'interface.reduce_motion': true } });
  });

  it('未知键 422 UNKNOWN', () => {
    const result = validateFeatureSettingPatch({ 'writing.not_exist': 1 }, { advanced: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failure).toMatchObject({ status: 422, code: 'FEATURE_SETTING_UNKNOWN' });
  });

  it('锁定项 409 READONLY', () => {
    const result = validateFeatureSettingPatch({ 'character.alias_max': 5 }, { advanced: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failure).toMatchObject({ status: 409, code: 'FEATURE_SETTING_READONLY' });
  });

  it('未接线项 409 NOT_WIRED（P0 高级项）', () => {
    const result = validateFeatureSettingPatch({ 'knowledge.chunk_size': 4000 }, { advanced: true });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.failure).toMatchObject({ status: 409, code: 'FEATURE_SETTING_NOT_WIRED' });
  });

  it('高级项未带 advanced 确认 409 ADVANCED_REQUIRED', () => {
    const result = validateFeatureSettingPatch({ 'knowledge.chunk_size': 4000 }, { advanced: false });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure).toMatchObject({ status: 409, code: 'FEATURE_SETTING_ADVANCED_REQUIRED' });
    }
  });

  it('确认后仍未接线（P0）409 NOT_WIRED', () => {
    const result = validateFeatureSettingPatch({ 'knowledge.chunk_size': 4000 }, { advanced: true });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failure).toMatchObject({ status: 409, code: 'FEATURE_SETTING_NOT_WIRED' });
    }
  });

  it('类型与范围非法 422 INVALID', () => {
    const outOfRange = validateFeatureSettingPatch({ 'writing.autosave_delay_ms': 50 }, { advanced: false });
    expect(outOfRange.ok).toBe(false);
    if (!outOfRange.ok) expect(outOfRange.failure).toMatchObject({ status: 422, code: 'FEATURE_SETTING_INVALID' });

    const wrongType = validateFeatureSettingPatch({ 'interface.reduce_motion': 'on' }, { advanced: false });
    expect(wrongType.ok).toBe(false);
    if (!wrongType.ok) expect(wrongType.failure).toMatchObject({ status: 422, code: 'FEATURE_SETTING_INVALID' });
  });
});

describe('isFeatureSettingValueValid', () => {
  it('数字不接受 NaN/Infinity/越界，布尔严格，字符串有长度上限', () => {
    expect(isFeatureSettingValueValid(capacityDefinition, 20)).toBe(true);
    expect(isFeatureSettingValueValid(capacityDefinition, 201)).toBe(false);
    expect(isFeatureSettingValueValid(capacityDefinition, Number.NaN)).toBe(false);
    expect(isFeatureSettingValueValid(capacityDefinition, '20')).toBe(false);
    const booleanDefinition: FeatureSettingDefinition = {
      key: 'interface.reduce_motion',
      category: 'interface',
      label: '减弱动效',
      description: '关闭过渡与动画',
      impact: '开启后更少动效',
      type: 'boolean',
      default: false,
      level: 'basic',
      source_kind: 'ui',
      runtime_state: 'active',
      source: 'apps/web/src/app.tsx'
    };
    expect(isFeatureSettingValueValid(booleanDefinition, true)).toBe(true);
    expect(isFeatureSettingValueValid(booleanDefinition, 1)).toBe(false);
    const stringDefinition: FeatureSettingDefinition = {
      key: 'interface.plot_node_geometry',
      category: 'interface',
      label: '剧情节点几何',
      description: '剧情节点尺寸与画布间距',
      impact: '改动会影响坐标与布局',
      type: 'string',
      default: '200×88',
      unit: '像素',
      level: 'locked',
      source_kind: 'ui',
      runtime_state: 'display_only',
      lock_reason: 'geometry',
      source: 'apps/web/src/plot/plot-layout.ts'
    };
    expect(isFeatureSettingValueValid(stringDefinition, 'a'.repeat(200))).toBe(true);
    expect(isFeatureSettingValueValid(stringDefinition, 'a'.repeat(201))).toBe(false);
  });
});

describe('findFeatureSettingPairViolation', () => {
  it('默认值满足成对约束时不报错', () => {
    expect(findFeatureSettingPairViolation({})).toBeNull();
  });

  it('列表上限小于默认条数时报错', () => {
    expect(
      findFeatureSettingPairViolation({
        'character.list_default_limit': 800,
        'character.list_max_limit': 500
      })
    ).toMatchObject({ status: 422, code: 'FEATURE_SETTING_INVALID' });
  });

  it('自动采纳阈值不大于待确认阈值时报错', () => {
    expect(
      findFeatureSettingPairViolation({
        'knowledge.confidence_auto_threshold': 0.4,
        'knowledge.confidence_confirm_threshold': 0.5
      })
    ).toMatchObject({ status: 422, code: 'FEATURE_SETTING_INVALID' });
  });
});

describe('diffFeatureSettingOverrides', () => {
  it('只返回真正变化的键，并按默认值补 old', () => {
    const changes = diffFeatureSettingOverrides(
      { 'writing.autosave_delay_ms': 300 },
      { 'writing.autosave_delay_ms': 500, 'interface.reduce_motion': true }
    );
    expect(changes).toEqual([
      { key: 'writing.autosave_delay_ms', old: 300, new: 500 },
      { key: 'interface.reduce_motion', old: false, new: true }
    ]);
    expect(diffFeatureSettingOverrides({ 'writing.autosave_delay_ms': 500 }, { 'writing.autosave_delay_ms': 500 })).toEqual(
      []
    );
  });
});
