import { describe, expect, it } from 'vitest';
import {
  buildEffectiveFlags,
  indexRuntimeFlagRows,
  ledgerStatus,
  ledgerToCsv,
  resolveRuntimeFlag,
  validateRuntimeFlagMutation,
  type RuntimeFlagRow,
  type RuntimeFlagSnapshot
} from './runtime-flags.logic';

// 运行态开关解析内核单测（技术方案 v1.0 §七「单元（无 DB）」全部项）：
// ① 四级优先级矩阵（含 work 未命中回落 author）；② percent 分桶；③ 非法行跳过；
// ④ 敏感开关无到期拒绝；⑤ reason 由契约兜底，此处验证与时间相关的拒绝分支。

const AUTHOR = '11111111-1111-4111-8111-111111111111';
const OTHER_AUTHOR = '22222222-2222-4222-8222-222222222222';
const WORK = '33333333-3333-4333-8333-333333333333';
const OTHER_WORK = '44444444-4444-4444-8444-444444444444';

let seq = 0;
function row(partial: Partial<RuntimeFlagRow> & Pick<RuntimeFlagRow, 'flag_key' | 'scope_type'>): RuntimeFlagRow {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    scope_id: null,
    enabled: true,
    percent: null,
    reason: '单测覆盖行',
    created_by: AUTHOR,
    created_at: new Date(Date.UTC(2026, 11, 20, 0, 0, seq)),
    expires_at: null,
    revoked_at: null,
    ...partial
  };
}

function snapshotOf(rows: RuntimeFlagRow[], now = new Date('2026-12-20T12:00:00Z')): RuntimeFlagSnapshot {
  const built = indexRuntimeFlagRows(rows, now);
  return {
    version: 1,
    loadedAt: now.getTime(),
    expiresAt: now.getTime() + 5000,
    index: built.index,
    invalid: built.invalid,
    rows: built.active.length
  };
}

describe('优先级矩阵：work > author > global > env', () => {
  const global = row({ flag_key: 'PLOT_FORESHADOW', scope_type: 'global', enabled: false });
  const author = row({ flag_key: 'PLOT_FORESHADOW', scope_type: 'author', scope_id: AUTHOR, enabled: true });
  const work = row({ flag_key: 'PLOT_FORESHADOW', scope_type: 'work', scope_id: WORK, enabled: false });
  const index = snapshotOf([global, author, work]).index;

  it('work 命中优先于 author 与 global', () => {
    expect(resolveRuntimeFlag(index, 'PLOT_FORESHADOW', { authorId: AUTHOR, workId: WORK })).toMatchObject({
      value: false,
      scope: 'work'
    });
  });

  it('work 未命中回落 author', () => {
    expect(resolveRuntimeFlag(index, 'PLOT_FORESHADOW', { authorId: AUTHOR, workId: OTHER_WORK })).toMatchObject({
      value: true,
      scope: 'author'
    });
  });

  it('author 未命中回落 global；无任何覆盖返回 null（由调用方回落 env）', () => {
    expect(resolveRuntimeFlag(index, 'PLOT_FORESHADOW', { authorId: OTHER_AUTHOR, workId: OTHER_WORK })).toMatchObject({
      value: false,
      scope: 'global'
    });
    expect(resolveRuntimeFlag(index, 'PLOT_TIMELINE', { authorId: AUTHOR })).toBeNull();
  });
});

describe('author + percent 群体分桶（D2）', () => {
  it('percent=100 全量命中，percent=0 不命中；exact 行按 scope_id 命中', () => {
    const cohort = row({ flag_key: 'PLOT_TIMELINE', scope_type: 'author', scope_id: AUTHOR, percent: 100 });
    const zero = row({ flag_key: 'PLOT_CONSISTENCY', scope_type: 'author', scope_id: AUTHOR, percent: 0 });
    const exact = row({ flag_key: 'PLOT_HOOKS', scope_type: 'author', scope_id: AUTHOR });
    const index = snapshotOf([cohort, zero, exact]).index;

    expect(resolveRuntimeFlag(index, 'PLOT_TIMELINE', { authorId: OTHER_AUTHOR })?.value).toBe(true);
    expect(resolveRuntimeFlag(index, 'PLOT_CONSISTENCY', { authorId: AUTHOR })).toBeNull();
    expect(resolveRuntimeFlag(index, 'PLOT_HOOKS', { authorId: AUTHOR })?.value).toBe(true);
    expect(resolveRuntimeFlag(index, 'PLOT_HOOKS', { authorId: OTHER_AUTHOR })).toBeNull();
  });
});

describe('非法行跳过（不使整个解析失败）', () => {
  it('未知键 / percent 越界 / global 带 scope_id / work 缺 scope_id / 敏感 global 全部被挑出', () => {
    const now = new Date('2026-12-20T12:00:00Z');
    const built = indexRuntimeFlagRows(
      [
        row({ flag_key: 'NOT_A_FLAG', scope_type: 'global' }),
        row({ flag_key: 'PLOT_FORESHADOW', scope_type: 'author', scope_id: AUTHOR, percent: 150 }),
        row({ flag_key: 'PLOT_TIMELINE', scope_type: 'global', scope_id: AUTHOR }),
        row({ flag_key: 'PLOT_CONSISTENCY', scope_type: 'work' }),
        row({ flag_key: 'CHARACTER_MEMORY', scope_type: 'global' }),
        row({ flag_key: 'PLOT_HOOKS', scope_type: 'global' })
      ],
      now
    );
    expect(built.invalid).toHaveLength(5);
    expect(built.active).toHaveLength(1);
    expect(built.invalid.map((item) => item.reason)).toEqual([
      '未知开关键：NOT_A_FLAG',
      'percent 越界：150',
      'global 作用域不得带 scope_id',
      'work 作用域缺少 scope_id',
      '敏感开关禁止 global 作用域（D3）'
    ]);
  });

  it('已吊销与已过期的行不进索引', () => {
    const now = new Date('2026-12-20T12:00:00Z');
    const built = indexRuntimeFlagRows(
      [
        row({ flag_key: 'PLOT_FORESHADOW', scope_type: 'global', revoked_at: new Date('2026-12-19T00:00:00Z') }),
        row({ flag_key: 'PLOT_TIMELINE', scope_type: 'global', expires_at: new Date('2026-12-20T11:59:59Z') }),
        row({ flag_key: 'PLOT_HOOKS', scope_type: 'global', expires_at: new Date('2026-12-21T00:00:00Z') })
      ],
      now
    );
    expect(built.active).toHaveLength(1);
    expect(built.invalid).toHaveLength(0);
  });
});

describe('effective 告警（§5.1 半边开启检测）', () => {
  const envReading = (flagKey: string) => flagKey === 'PLOT_FORESHADOW' || flagKey === 'CHARACTER_MEMORY';

  it('env 开 + 覆盖关 → ENV_ON_RUNTIME_OFF；env 关 + 覆盖开 → RUNTIME_ON_ENV_OFF', () => {
    const snapshot = snapshotOf([
      row({ flag_key: 'PLOT_FORESHADOW', scope_type: 'author', scope_id: AUTHOR, enabled: false }),
      row({ flag_key: 'PLOT_TIMELINE', scope_type: 'author', scope_id: AUTHOR, enabled: true }),
      row({ flag_key: 'PLOT_DERIVE_FORK', scope_type: 'author', scope_id: AUTHOR, enabled: true }),
      row({ flag_key: 'KNOWLEDGE_RECALL_LAYERED', scope_type: 'author', scope_id: AUTHOR, enabled: true })
    ]);
    const built = buildEffectiveFlags(snapshot, { authorId: AUTHOR }, { envReading, forcedEnv: false });
    const codes = built.warnings.map((warning) => `${warning.code}:${warning.flag_key}`);
    expect(codes).toContain('ENV_ON_RUNTIME_OFF:PLOT_FORESHADOW');
    expect(codes).toContain('RUNTIME_ON_ENV_OFF:PLOT_TIMELINE');
    // service-only（无 web 映射）开启 → NO_WEB_FLAG；dual（PLOT_TIMELINE / PLOT_DERIVE_FORK）不应出现
    expect(codes).toContain('NO_WEB_FLAG:KNOWLEDGE_RECALL_LAYERED');
    expect(codes).not.toContain('NO_WEB_FLAG:PLOT_TIMELINE');
    // D-1=A：PLOT_DERIVE_FORK 已改 dual（plot.deriveFork），不再报半边
    expect(codes).not.toContain('NO_WEB_FLAG:PLOT_DERIVE_FORK');
  });

  it('敏感开关开启 → SENSITIVE_ACTIVE（带到期时间）；service-only 无 web 名 → NO_WEB_FLAG', () => {
    const snapshot = snapshotOf([
      row({
        flag_key: 'CHARACTER_MEMORY',
        scope_type: 'author',
        scope_id: AUTHOR,
        expires_at: new Date('2026-12-21T00:00:00Z')
      }),
      row({ flag_key: 'CHARACTER_DUET', scope_type: 'author', scope_id: AUTHOR })
    ]);
    const built = buildEffectiveFlags(snapshot, { authorId: AUTHOR }, { envReading, forcedEnv: false });
    const sensitive = built.warnings.filter((warning) => warning.code === 'SENSITIVE_ACTIVE');
    expect(sensitive.map((warning) => warning.flag_key).sort()).toEqual(['CHARACTER_DUET', 'CHARACTER_MEMORY']);
    expect(sensitive.find((warning) => warning.flag_key === 'CHARACTER_MEMORY')?.message).toContain('2026-12-21');
    expect(built.warnings.filter((warning) => warning.code === 'NO_WEB_FLAG').map((warning) => warning.flag_key)).toEqual([
      'CHARACTER_MEMORY',
      'CHARACTER_DUET'
    ]);
    const memory = built.flags.find((flag) => flag.flag_key === 'CHARACTER_MEMORY');
    expect(memory).toMatchObject({ sensitive: true, scope: 'author', effective_value: true, web_flag: null });
  });

  it('force-env 时不看覆盖，全部回 env 并给出 FORCED_ENV；非法行给 INVALID_ROW', () => {
    const snapshot = snapshotOf([
      row({ flag_key: 'PLOT_TIMELINE', scope_type: 'author', scope_id: AUTHOR, enabled: true }),
      row({ flag_key: 'NOT_A_FLAG', scope_type: 'global' })
    ]);
    const built = buildEffectiveFlags(snapshot, { authorId: AUTHOR }, { envReading, forcedEnv: true });
    const timeline = built.flags.find((flag) => flag.flag_key === 'PLOT_TIMELINE');
    expect(timeline).toMatchObject({ scope: 'env', effective_value: false, overridden: false });
    expect(built.warnings.map((warning) => warning.code)).toContain('FORCED_ENV');
    expect(built.warnings.map((warning) => warning.code)).toContain('INVALID_ROW');
  });
});

describe('validateRuntimeFlagMutation（敏感策略 D3）', () => {
  const options = {
    now: new Date('2026-12-20T00:00:00Z'),
    sensitiveTtlHours: 24,
    activeSensitiveKeys: [] as string[]
  };
  const base = {
    flag_key: 'CHARACTER_MEMORY',
    scope_type: 'author' as const,
    scope_id: AUTHOR,
    enabled: true,
    reason: '灰度观察'
  };

  it('未知键 422；敏感开关 global 422；缺到期 422；超过 24h 422', () => {
    expect(validateRuntimeFlagMutation({ ...base, flag_key: 'NOT_A_FLAG' }, options)).toMatchObject({
      ok: false,
      status: 422,
      code: 'RUNTIME_FLAG_UNKNOWN'
    });
    expect(
      validateRuntimeFlagMutation({ ...base, scope_type: 'global', scope_id: null }, options)
    ).toMatchObject({ ok: false, code: 'RUNTIME_FLAG_SENSITIVE_GLOBAL_FORBIDDEN' });
    expect(validateRuntimeFlagMutation(base, options)).toMatchObject({
      ok: false,
      code: 'RUNTIME_FLAG_EXPIRY_REQUIRED'
    });
    expect(
      validateRuntimeFlagMutation({ ...base, expires_at: '2026-12-21T01:00:00Z' }, options)
    ).toMatchObject({ ok: false, code: 'RUNTIME_FLAG_EXPIRY_TOO_LONG' });
  });

  it('一次只开一个：已有其它敏感开关时 409', () => {
    expect(
      validateRuntimeFlagMutation(
        { ...base, expires_at: '2026-12-20T12:00:00Z' },
        { ...options, activeSensitiveKeys: ['AI_SUBGRAPH_INJECTION'] }
      )
    ).toMatchObject({ ok: false, status: 409, code: 'RUNTIME_FLAG_SENSITIVE_CONFLICT' });
    // 同一个键的旧行不算冲突（允许续期/改作用域）
    expect(
      validateRuntimeFlagMutation(
        { ...base, expires_at: '2026-12-20T12:00:00Z' },
        { ...options, activeSensitiveKeys: ['CHARACTER_MEMORY'] }
      ).ok
    ).toBe(true);
  });

  it('敏感开关关闭（应急回滚）不强制到期；普通开关 global 合法', () => {
    expect(validateRuntimeFlagMutation({ ...base, enabled: false }, options).ok).toBe(true);
    const normal = validateRuntimeFlagMutation(
      { flag_key: 'PLOT_FORESHADOW', scope_type: 'global', scope_id: null, enabled: true, reason: '全量开启' },
      options
    );
    expect(normal).toMatchObject({ ok: true });
  });

  it('到期时间必须在未来；percent 仅 author', () => {
    expect(
      validateRuntimeFlagMutation(
        { ...base, expires_at: '2026-12-19T00:00:00Z' },
        options
      )
    ).toMatchObject({ ok: false, code: 'RUNTIME_FLAG_EXPIRY_REQUIRED' });
    expect(
      validateRuntimeFlagMutation(
        { flag_key: 'PLOT_FORESHADOW', scope_type: 'work', scope_id: WORK, enabled: true, reason: '作品灰度', percent: 20 },
        options
      )
    ).toMatchObject({ ok: false, code: 'RUNTIME_FLAG_INVALID_SCOPE' });
  });
});

describe('台账导出', () => {
  it('ledgerStatus 区分 active / revoked / expired', () => {
    const now = new Date('2026-12-20T00:00:00Z');
    expect(ledgerStatus({ revoked_at: null, expires_at: null }, now)).toBe('active');
    expect(ledgerStatus({ revoked_at: new Date('2026-12-19T00:00:00Z'), expires_at: null }, now)).toBe('revoked');
    expect(ledgerStatus({ revoked_at: null, expires_at: new Date('2026-12-19T00:00:00Z') }, now)).toBe('expired');
  });

  it('CSV 逐字段转义，表头与灰度签署表对齐', () => {
    const csv = ledgerToCsv([
      {
        id: '11111111-1111-4111-8111-111111111111',
        flag_key: 'PLOT_FORESHADOW',
        scope_type: 'work',
        scope_id: WORK,
        percent: null,
        enabled: true,
        reason: '含,逗号"与换行\n的原因',
        created_by: AUTHOR,
        created_at: '2026-12-20T00:00:00.000Z',
        expires_at: null,
        revoked_at: null,
        status: 'active'
      }
    ]);
    const lines = csv.trimEnd().split('\n');
    expect(lines[0]).toBe('id,flag_key,scope_type,scope_id,percent,enabled,reason,created_by,created_at,expires_at,revoked_at,status');
    expect(lines[1]).toContain('"含,逗号""与换行');
    expect(lines[2]).toContain('的原因"');
    expect(lines).toHaveLength(3); // 转义后的换行仍在一个字段内 → 2 行 + 末尾换行截断
  });
});
