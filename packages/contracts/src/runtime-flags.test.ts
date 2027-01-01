import { describe, expect, it } from 'vitest';
import {
  RUNTIME_FLAG_BINDINGS,
  RUNTIME_FLAG_SENSITIVE_KEYS,
  assertRuntimeFlagBindings,
  getRuntimeFlagBindingByEnvKey,
  getRuntimeFlagBindingByWebFlag,
  isRuntimeFlagEnvKey,
  runtimeFlagBucket,
  runtimeFlagUpsertRequestSchema,
  runtimeFlagsEffectiveSchema,
  runtimeFlagLedgerRowSchema,
  validateRuntimeFlagBindings,
  type RuntimeFlagBinding
} from './runtime-flags';

// 契约层用例（技术方案 v1.0 §5.1 / §七 单元项①③④⑤）：绑定表不变量、分桶确定性、
// 写入 schema 的作用域/百分比/原因/到期约束。全部不依赖 DB 与应用代码。

const bindings = RUNTIME_FLAG_BINDINGS as readonly RuntimeFlagBinding[];

describe('RUNTIME_FLAG_BINDINGS 不变量', () => {
  it('默认绑定表通过断言', () => {
    expect(validateRuntimeFlagBindings()).toEqual([]);
    expect(() => assertRuntimeFlagBindings()).not.toThrow();
  });

  it('敏感开关全部登记且标 marked sensitive，含五个 CHARACTER_* 与 PLOT_CONSISTENCY_*', () => {
    for (const key of RUNTIME_FLAG_SENSITIVE_KEYS) {
      const binding = getRuntimeFlagBindingByEnvKey(key);
      expect(binding, key).toBeDefined();
      expect(binding?.sensitive, key).toBe(true);
    }
    for (const key of [
      'CHARACTER_PROFILE_CARD',
      'CHARACTER_MEMORY',
      'CHARACTER_DUET',
      'CHARACTER_BINDING_V2',
      'CHARACTER_TEMPORAL_RELATIONS',
      'CHARACTER_MAP'
    ]) {
      expect(RUNTIME_FLAG_SENSITIVE_KEYS).toContain(key);
    }
    expect(RUNTIME_FLAG_SENSITIVE_KEYS).toHaveLength(10);
  });

  it('dual 映射可双向查询，PLOT_FORESHADOW ↔ plot.foreshadow', () => {
    expect(getRuntimeFlagBindingByEnvKey('PLOT_FORESHADOW')).toMatchObject({
      webFlag: 'plot.foreshadow',
      kind: 'dual'
    });
    expect(getRuntimeFlagBindingByWebFlag('plot.foreshadow')).toMatchObject({ envKey: 'PLOT_FORESHADOW' });
    expect(isRuntimeFlagEnvKey('PLOT_FORESHADOW')).toBe(true);
    expect(isRuntimeFlagEnvKey('plot.foreshadow')).toBe(false);
  });

  it('PLOT_CHAT_ROOM ↔ plot.chatRoom 按 dual 成对登记且非敏感（剧情 T1.3 / F-06）', () => {
    const binding = getRuntimeFlagBindingByEnvKey('PLOT_CHAT_ROOM');
    expect(binding).toMatchObject({ webFlag: 'plot.chatRoom', kind: 'dual' });
    expect(binding?.sensitive).toBeUndefined();
    expect(getRuntimeFlagBindingByWebFlag('plot.chatRoom')).toMatchObject({ envKey: 'PLOT_CHAT_ROOM' });
    expect(isRuntimeFlagEnvKey('PLOT_CHAT_ROOM')).toBe(true);
  });

  it('SETTINGS_EXPERIMENTAL ↔ settings.experimental 按 dual 成对登记且非敏感（R-2）', () => {
    const binding = getRuntimeFlagBindingByEnvKey('SETTINGS_EXPERIMENTAL');
    expect(binding).toMatchObject({ webFlag: 'settings.experimental', kind: 'dual' });
    expect(binding?.sensitive).toBeUndefined();
    expect(getRuntimeFlagBindingByWebFlag('settings.experimental')).toMatchObject({ envKey: 'SETTINGS_EXPERIMENTAL' });
    expect(isRuntimeFlagEnvKey('SETTINGS_EXPERIMENTAL')).toBe(true);
  });

  it('AGENT_TASK_WINDOW ↔ agent.taskWindow 按 dual 成对登记且非敏感（P4-1）', () => {
    const binding = getRuntimeFlagBindingByEnvKey('AGENT_TASK_WINDOW');
    expect(binding).toMatchObject({ webFlag: 'agent.taskWindow', kind: 'dual' });
    expect(binding?.sensitive).toBeUndefined();
    expect(getRuntimeFlagBindingByWebFlag('agent.taskWindow')).toMatchObject({ envKey: 'AGENT_TASK_WINDOW' });
    expect(RUNTIME_FLAG_SENSITIVE_KEYS).not.toContain('AGENT_TASK_WINDOW');
  });

  it('web-only 不参与服务端 resolve，且不得标敏感', () => {
    const webOnly = bindings.filter((binding) => binding.kind === 'web-only');
    expect(webOnly.length).toBeGreaterThan(0);
    expect(webOnly.every((binding) => binding.envKey === null && !binding.sensitive)).toBe(true);
    const mismeasured: RuntimeFlagBinding[] = [...bindings, { envKey: null, webFlag: 'editor.x', kind: 'web-only', sensitive: true }];
    expect(validateRuntimeFlagBindings(mismeasured)).toContain('web-only 不得标敏感：editor.x');
  });

  it('重复 envKey / 缺失 webFlag / 敏感标记漂移都能被拦下', () => {
    const duplicated: RuntimeFlagBinding[] = [
      ...bindings,
      { envKey: 'PLOT_FORESHADOW', webFlag: 'plot.other', kind: 'dual' }
    ];
    expect(validateRuntimeFlagBindings(duplicated)).toContain('envKey 重复：PLOT_FORESHADOW');

    const missingWeb: RuntimeFlagBinding[] = [...bindings, { envKey: 'SOMETHING_NEW', webFlag: null, kind: 'dual' }];
    expect(validateRuntimeFlagBindings(missingWeb)).toContain('dual 必须同时给 envKey 与 webFlag：SOMETHING_NEW');

    const unflagged: RuntimeFlagBinding[] = bindings.map((binding) =>
      binding.envKey === 'CHARACTER_MEMORY' ? { ...binding, sensitive: false } : binding
    );
    expect(validateRuntimeFlagBindings(unflagged)).toContain('敏感标记与名单不一致：CHARACTER_MEMORY');
  });
});

describe('runtimeFlagBucket 分桶', () => {
  it('同输入恒定，跨调用不变', () => {
    const first = runtimeFlagBucket('11111111-1111-4111-8111-111111111111', 'PLOT_FORESHADOW');
    expect(runtimeFlagBucket('11111111-1111-4111-8111-111111111111', 'PLOT_FORESHADOW')).toBe(first);
    expect(first).toBe(runtimeFlagBucket('11111111-1111-4111-8111-111111111111', 'PLOT_FORESHADOW'));
  });

  it('2000 个作者分布均匀：单桶不出现空桶/双倍，30% 命中率偏差 <5%', () => {
    const buckets = new Array<number>(100).fill(0);
    const samples = 2000;
    for (let index = 0; index < samples; index += 1) {
      const bucket = runtimeFlagBucket(`author-${index}`, 'PLOT_FORESHADOW');
      expect(bucket).toBeGreaterThanOrEqual(0);
      expect(bucket).toBeLessThan(100);
      buckets[bucket] += 1;
    }
    const expected = samples / 100;
    for (const count of buckets) {
      // 桶级波动允许 ±75%（顺序字符串本身带有相关性），关键是「不空桶、不翻倍」
      expect(count).toBeGreaterThanOrEqual(expected * 0.25);
      expect(count).toBeLessThanOrEqual(expected * 1.75);
    }
    // percent=30 的群体命中数应接近 30%（允许 ±5% 绝对偏差）
    const hit = buckets.slice(0, 30).reduce((sum, count) => sum + count, 0);
    expect(Math.abs(hit / samples - 0.3)).toBeLessThanOrEqual(0.05);
  });
});

describe('runtimeFlagUpsertRequestSchema 作用域约束', () => {
  const base = {
    flag_key: 'PLOT_FORESHADOW',
    scope_type: 'global' as const,
    enabled: true,
    reason: '灰度开启'
  };

  it('global 合法、author 必须带 scope_id、percent 只允许 author', () => {
    expect(runtimeFlagUpsertRequestSchema.safeParse(base).success).toBe(true);
    expect(runtimeFlagUpsertRequestSchema.safeParse({ ...base, scope_type: 'author' }).success).toBe(false);
    expect(runtimeFlagUpsertRequestSchema.safeParse({ ...base, percent: 30 }).success).toBe(false);
    expect(
      runtimeFlagUpsertRequestSchema.safeParse({
        ...base,
        scope_type: 'author',
        scope_id: '11111111-1111-4111-8111-111111111111',
        percent: 30
      }).success
    ).toBe(true);
    expect(runtimeFlagUpsertRequestSchema.safeParse({ ...base, scope_id: '11111111-1111-4111-8111-111111111111' }).success).toBe(false);
  });

  it('reason 少于 4 字符拒绝；flag_key 必须大写蛇形', () => {
    expect(runtimeFlagUpsertRequestSchema.safeParse({ ...base, reason: '开' }).success).toBe(false);
    expect(runtimeFlagUpsertRequestSchema.safeParse({ ...base, flag_key: 'plot.foreshadow' }).success).toBe(false);
  });

  it('expires_at 必须是带时区的 ISO 时间', () => {
    expect(runtimeFlagUpsertRequestSchema.safeParse({ ...base, expires_at: '2026-12-21T00:00:00Z' }).success).toBe(true);
    expect(runtimeFlagUpsertRequestSchema.safeParse({ ...base, expires_at: '2026-12-21' }).success).toBe(false);
  });
});

describe('effective / ledger 形状', () => {
  it('effective 可解析，警告码限于枚举', () => {
    const parsed = runtimeFlagsEffectiveSchema.safeParse({
      enabled: true,
      version: 3,
      generated_at: '2026-12-20T00:00:00Z',
      forced_env: false,
      flags: [
        {
          flag_key: 'PLOT_FORESHADOW',
          web_flag: 'plot.foreshadow',
          kind: 'dual',
          sensitive: false,
          env_value: false,
          effective_value: true,
          scope: 'author',
          expires_at: null,
          overridden: true
        }
      ],
      warnings: [{ code: 'ENV_ON_RUNTIME_OFF', flag_key: 'PLOT_FORESHADOW', message: 'env 开、运行态关' }]
    });
    expect(parsed.success).toBe(true);
    expect(
      runtimeFlagsEffectiveSchema.safeParse({
        enabled: true,
        version: 1,
        generated_at: '2026-12-20T00:00:00Z',
        forced_env: false,
        flags: [],
        warnings: [{ code: 'NOT_A_CODE', flag_key: null, message: 'x' }]
      }).success
    ).toBe(false);
  });

  it('台账行状态限于 active / revoked / expired', () => {
    const row = {
      id: '11111111-1111-4111-8111-111111111111',
      flag_key: 'PLOT_FORESHADOW',
      scope_type: 'work',
      scope_id: '22222222-2222-4222-8222-222222222222',
      percent: null,
      enabled: true,
      reason: '试点作品',
      created_by: '33333333-3333-4333-8333-333333333333',
      created_at: '2026-12-20T00:00:00Z',
      expires_at: null,
      revoked_at: null,
      status: 'active'
    };
    expect(runtimeFlagLedgerRowSchema.safeParse(row).success).toBe(true);
    expect(runtimeFlagLedgerRowSchema.safeParse({ ...row, status: 'deleted' }).success).toBe(false);
  });
});
