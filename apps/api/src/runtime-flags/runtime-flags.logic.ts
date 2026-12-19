import {
  RUNTIME_FLAG_BINDINGS,
  RUNTIME_FLAG_ERROR_CODES,
  RUNTIME_FLAG_SENSITIVE_KEYS,
  RUNTIME_FLAG_WARNING_CODES,
  isRuntimeFlagEnvKey,
  isSensitiveRuntimeFlag,
  runtimeFlagBucket,
  type RuntimeFlagBindingKind,
  type RuntimeFlagEffectiveItem,
  type RuntimeFlagEffectiveScope,
  type RuntimeFlagLedgerStatus,
  type RuntimeFlagScopeType,
  type RuntimeFlagWarning,
  type RuntimeFlagWarningCode
} from '@storyforge/contracts';

// 运行态开关的解析内核（技术方案 v1.0 §3.2 / §四 / §5.1 / §5.2）。
// 全部为纯函数：不读 env、不碰 DataSource，可直接单测「优先级矩阵 / 非法行 / 敏感策略」。

export interface RuntimeFlagRow {
  id: string;
  flag_key: string;
  scope_type: RuntimeFlagScopeType;
  scope_id: string | null;
  enabled: boolean;
  percent: number | null;
  reason: string;
  created_by: string;
  created_at: Date;
  expires_at: Date | null;
  revoked_at: Date | null;
}

export interface RuntimeFlagContext {
  authorId?: string | undefined;
  workId?: string | undefined;
}

export interface InvalidRuntimeFlagRow {
  id: string;
  flag_key: string;
  reason: string;
}

export interface RuntimeFlagIndex {
  /** key → 作用域分桶；同一键同作用域命中多行时按 created_at 升序取第一条 */
  byKey: Map<string, { global: RuntimeFlagRow[]; author: RuntimeFlagRow[]; work: RuntimeFlagRow[] }>;
}

export interface ResolvedRuntimeFlag {
  value: boolean;
  scope: Exclude<RuntimeFlagEffectiveScope, 'env'>;
  row: RuntimeFlagRow;
}

export interface RuntimeFlagSnapshot {
  version: number;
  loadedAt: number;
  expiresAt: number;
  index: RuntimeFlagIndex;
  invalid: InvalidRuntimeFlagRow[];
  /** 参与建快照的有效行数 */
  rows: number;
}

export type RuntimeFlagFailure = {
  ok: false;
  status: 409 | 422;
  code: string;
  message: string;
};

export type RuntimeFlagMutationValidation =
  | {
      ok: true;
      normalized: { scope_id: string | null; percent: number | null; expires_at: Date | null };
    }
  | RuntimeFlagFailure;

const EMPTY_SCOPE = (): { global: RuntimeFlagRow[]; author: RuntimeFlagRow[]; work: RuntimeFlagRow[] } => ({
  global: [],
  author: [],
  work: []
});

function toDate(value: Date | string | null): Date | null {
  if (value === null) return null;
  return value instanceof Date ? value : new Date(value);
}

/** DB 行 → 内存行；percent 用 number 归一（pg 的 int4 已是 number，这里只兜底字符串驱动） */
export function toRuntimeFlagRow(raw: Record<string, unknown>): RuntimeFlagRow {
  return {
    id: String(raw.id),
    flag_key: String(raw.flag_key),
    scope_type: raw.scope_type as RuntimeFlagScopeType,
    scope_id: raw.scope_id === null || raw.scope_id === undefined ? null : String(raw.scope_id),
    enabled: raw.enabled === true,
    percent: raw.percent === null || raw.percent === undefined ? null : Number(raw.percent),
    reason: String(raw.reason ?? ''),
    created_by: String(raw.created_by ?? ''),
    created_at: toDate(raw.created_at as Date | string) ?? new Date(0),
    expires_at: toDate(raw.expires_at as Date | string | null),
    revoked_at: toDate(raw.revoked_at as Date | string | null)
  };
}

/**
 * 建索引并把非法行挑出来（§3.2 / §5.2：非法行跳过 + 告警，不使整个解析失败）。
 * 已吊销 / 已过期的行在这里直接丢弃，调用方不需要再判一次。
 */
export function indexRuntimeFlagRows(rows: readonly RuntimeFlagRow[], now: Date): {
  index: RuntimeFlagIndex;
  invalid: InvalidRuntimeFlagRow[];
  active: RuntimeFlagRow[];
} {
  const index: RuntimeFlagIndex = { byKey: new Map() };
  const invalid: InvalidRuntimeFlagRow[] = [];
  const active: RuntimeFlagRow[] = [];

  for (const row of rows) {
    if (row.revoked_at) continue;
    if (row.expires_at && row.expires_at.getTime() <= now.getTime()) continue;

    const fail = (reason: string) => invalid.push({ id: row.id, flag_key: row.flag_key, reason });
    if (!isRuntimeFlagEnvKey(row.flag_key)) {
      fail(`未知开关键：${row.flag_key}`);
      continue;
    }
    if (!['global', 'author', 'work'].includes(row.scope_type)) {
      fail(`作用域非法：${String(row.scope_type)}`);
      continue;
    }
    if (row.scope_type === 'global' && row.scope_id !== null) {
      fail('global 作用域不得带 scope_id');
      continue;
    }
    if (row.scope_type !== 'global' && row.scope_id === null) {
      fail(`${row.scope_type} 作用域缺少 scope_id`);
      continue;
    }
    if (row.percent !== null && (!Number.isInteger(row.percent) || row.percent < 0 || row.percent > 100)) {
      fail(`percent 越界：${String(row.percent)}`);
      continue;
    }
    if (row.percent !== null && row.scope_type !== 'author') {
      fail('percent 仅允许 author 作用域（D2）');
      continue;
    }
    // D3：敏感开关禁 global；历史脏行一律跳过并告警
    if (row.scope_type === 'global' && isSensitiveRuntimeFlag(row.flag_key)) {
      fail('敏感开关禁止 global 作用域（D3）');
      continue;
    }

    const bucket = index.byKey.get(row.flag_key) ?? EMPTY_SCOPE();
    bucket[row.scope_type].push(row);
    index.byKey.set(row.flag_key, bucket);
    active.push(row);
  }

  // 同键同作用域按创建时间升序，保证「多行命中取最早一条」稳定
  for (const bucket of index.byKey.values()) {
    bucket.global.sort((left, right) => left.created_at.getTime() - right.created_at.getTime());
    bucket.author.sort((left, right) => left.created_at.getTime() - right.created_at.getTime());
    bucket.work.sort((left, right) => left.created_at.getTime() - right.created_at.getTime());
  }

  return { index, invalid, active };
}

/**
 * 生效值解析（§3.2）：work（精确 work_id）> author > global > env(null)。
 * author 作用域：percent 为空 = 精确名单（scope_id === authorId）；
 * percent 非空 = 按作者哈希分桶的群体灰度（D2：百分比只保留 author 作用域）。
 */
export function resolveRuntimeFlag(
  index: RuntimeFlagIndex,
  flagKey: string,
  context: RuntimeFlagContext
): ResolvedRuntimeFlag | null {
  const bucket = index.byKey.get(flagKey);
  if (!bucket) return null;

  if (context.workId) {
    const workRow = bucket.work.find(
      (row) => row.scope_id === context.workId && matchesPercent(row, context)
    );
    if (workRow) return { value: workRow.enabled, scope: 'work', row: workRow };
  }
  if (context.authorId) {
    const authorRow = bucket.author.find(
      (row) =>
        (row.percent === null ? row.scope_id === context.authorId : true) && matchesPercent(row, context)
    );
    if (authorRow) return { value: authorRow.enabled, scope: 'author', row: authorRow };
  }
  const globalRow = bucket.global[0];
  if (globalRow) return { value: globalRow.enabled, scope: 'global', row: globalRow };
  return null;
}

function matchesPercent(row: RuntimeFlagRow, context: RuntimeFlagContext): boolean {
  if (row.percent === null) return true;
  if (!context.authorId) return false;
  return runtimeFlagBucket(context.authorId, row.flag_key) < row.percent;
}

export interface BuildEffectiveOptions {
  envReading: (flagKey: string) => boolean;
  forcedEnv: boolean;
}

/** effective 快照：env 默认 + 该作者上下文的覆盖结果 + 告警（§3.3 / §5.1） */
export function buildEffectiveFlags(
  snapshot: RuntimeFlagSnapshot,
  context: RuntimeFlagContext,
  options: BuildEffectiveOptions
): { flags: RuntimeFlagEffectiveItem[]; warnings: RuntimeFlagWarning[] } {
  const flags: RuntimeFlagEffectiveItem[] = [];
  const warnings: RuntimeFlagWarning[] = [];

  for (const binding of RUNTIME_FLAG_BINDINGS as readonly {
    envKey: string | null;
    webFlag: string | null;
    kind: RuntimeFlagBindingKind;
    sensitive?: boolean;
  }[]) {
    if (!binding.envKey) continue;
    const flagKey = binding.envKey;
    const envValue = options.envReading(flagKey);
    const resolved = options.forcedEnv ? null : resolveRuntimeFlag(snapshot.index, flagKey, context);
    const effectiveValue = resolved ? resolved.value : envValue;
    const sensitive = isSensitiveRuntimeFlag(flagKey);

    flags.push({
      flag_key: flagKey,
      web_flag: binding.webFlag,
      kind: binding.kind,
      sensitive,
      env_value: envValue,
      effective_value: effectiveValue,
      scope: resolved ? resolved.scope : 'env',
      expires_at: resolved?.row.expires_at ? resolved.row.expires_at.toISOString() : null,
      overridden: resolved !== null
    });

    if (options.forcedEnv) {
      continue;
    }
    if (envValue && !effectiveValue) {
      warnings.push(warning('ENV_ON_RUNTIME_OFF', flagKey, `${flagKey}：env 已开但运行态覆盖为关`));
    }
    if (!envValue && effectiveValue) {
      warnings.push(warning('RUNTIME_ON_ENV_OFF', flagKey, `${flagKey}：运行态覆盖已开但 env 默认关`));
    }
    if (sensitive && effectiveValue) {
      const expiresAt = resolved?.row.expires_at;
      warnings.push(
        warning(
          'SENSITIVE_ACTIVE',
          flagKey,
          expiresAt
            ? `${flagKey}（敏感开关）处于开启状态，将于 ${expiresAt.toISOString()} 自动失效`
            : `${flagKey}（敏感开关）处于开启状态`
        )
      );
    }
    if (effectiveValue && binding.kind === 'service-only') {
      warnings.push(warning('NO_WEB_FLAG', flagKey, `${flagKey}：前端没有同名开关，开启后需确认入口可见性`));
    }
  }

  for (const row of snapshot.invalid) {
    warnings.push(warning('INVALID_ROW', row.flag_key, `已跳过非法覆盖行 ${row.id}：${row.reason}`));
  }
  if (options.forcedEnv) {
    warnings.push(warning('FORCED_ENV', null, 'force-env 强制位生效中：全部开关回到 env 默认值（重启后失效）'));
  }

  return { flags, warnings };
}

function warning(code: RuntimeFlagWarningCode, flagKey: string | null, message: string): RuntimeFlagWarning {
  // 防御：告警码必须来自契约枚举，避免前端拿到未知码
  if (!RUNTIME_FLAG_WARNING_CODES.includes(code)) {
    return { code: 'INVALID_ROW', flag_key: flagKey, message };
  }
  return { code, flag_key: flagKey, message };
}

export interface ValidateMutationOptions {
  now: Date;
  sensitiveTtlHours: number;
  /** 当前已开启的敏感开关键（用于「一次只开一个」）；同一键的旧行由调用方排除 */
  activeSensitiveKeys: readonly string[];
}

/**
 * 写入校验（§四 / D3）。契约层已挡住形状问题，这里只做「与时间/现状相关」的判定：
 * 未知键、敏感开关 global、必须带 ≤24h 到期、一次只开一个、到期必须在未来。
 */
export function validateRuntimeFlagMutation(
  input: {
    flag_key: string;
    scope_type: RuntimeFlagScopeType;
    scope_id?: string | null | undefined;
    enabled: boolean;
    percent?: number | null | undefined;
    reason: string;
    expires_at?: string | null | undefined;
  },
  options: ValidateMutationOptions
): RuntimeFlagMutationValidation {
  const fail = (status: 409 | 422, code: string, message: string): RuntimeFlagFailure => ({
    ok: false,
    status,
    code,
    message
  });

  if (!isRuntimeFlagEnvKey(input.flag_key)) {
    return fail(422, RUNTIME_FLAG_ERROR_CODES.UNKNOWN, `未知开关键：${input.flag_key}`);
  }
  if (input.scope_type === 'global' && input.scope_id) {
    return fail(422, RUNTIME_FLAG_ERROR_CODES.INVALID_SCOPE, 'global 作用域不得指定 scope_id');
  }
  if (input.scope_type !== 'global' && !input.scope_id) {
    return fail(422, RUNTIME_FLAG_ERROR_CODES.INVALID_SCOPE, `${input.scope_type} 作用域必须指定 scope_id`);
  }
  const percent = input.percent ?? null;
  if (percent !== null && input.scope_type !== 'author') {
    return fail(422, RUNTIME_FLAG_ERROR_CODES.INVALID_SCOPE, 'percent 仅用于 author 作用域（D2）');
  }

  let expiresAt: Date | null = null;
  if (input.expires_at) {
    expiresAt = new Date(input.expires_at);
    if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= options.now.getTime()) {
      return fail(422, RUNTIME_FLAG_ERROR_CODES.EXPIRY_REQUIRED, 'expires_at 必须晚于当前时间');
    }
  }

  if (isSensitiveRuntimeFlag(input.flag_key)) {
    if (input.scope_type === 'global') {
      return fail(
        422,
        RUNTIME_FLAG_ERROR_CODES.SENSITIVE_GLOBAL_FORBIDDEN,
        `${input.flag_key} 是敏感开关，禁止 global 作用域（D3：只允许 author / work）`
      );
    }
    if (input.enabled) {
      if (!expiresAt) {
        return fail(
          422,
          RUNTIME_FLAG_ERROR_CODES.EXPIRY_REQUIRED,
          `${input.flag_key} 是敏感开关，开启时必须带 expires_at（≤${options.sensitiveTtlHours}h）`
        );
      }
      const maxExpiry = options.now.getTime() + options.sensitiveTtlHours * 60 * 60 * 1000;
      if (expiresAt.getTime() > maxExpiry) {
        return fail(
          422,
          RUNTIME_FLAG_ERROR_CODES.EXPIRY_TOO_LONG,
          `${input.flag_key} 是敏感开关，expires_at 不得超过 ${options.sensitiveTtlHours} 小时`
        );
      }
      const others = options.activeSensitiveKeys.filter(
        (key) => key !== input.flag_key && (RUNTIME_FLAG_SENSITIVE_KEYS as readonly string[]).includes(key)
      );
      if (others.length > 0) {
        return fail(
          409,
          RUNTIME_FLAG_ERROR_CODES.SENSITIVE_CONFLICT,
          `敏感开关一次只允许开一个：当前已开 ${others.join('、')}`
        );
      }
    }
  }

  return {
    ok: true,
    normalized: {
      scope_id: input.scope_type === 'global' ? null : (input.scope_id ?? null),
      percent,
      expires_at: expiresAt
    }
  };
}

/** 台账状态：吊销优先于到期（一行只能二选一由写路径保证） */
export function ledgerStatus(row: Pick<RuntimeFlagRow, 'revoked_at' | 'expires_at'>, now: Date): RuntimeFlagLedgerStatus {
  if (row.revoked_at) return 'revoked';
  if (row.expires_at && row.expires_at.getTime() <= now.getTime()) return 'expired';
  return 'active';
}

export const LEDGER_CSV_HEADER = [
  'id',
  'flag_key',
  'scope_type',
  'scope_id',
  'percent',
  'enabled',
  'reason',
  'created_by',
  'created_at',
  'expires_at',
  'revoked_at',
  'status'
] as const;

/** 台账 CSV 导出（§5.3）：字段与灰度签署表对齐，逐字段转义 */
export function ledgerToCsv(
  rows: readonly {
    id: string;
    flag_key: string;
    scope_type: string;
    scope_id: string | null;
    percent: number | null;
    enabled: boolean;
    reason: string;
    created_by: string;
    created_at: string;
    expires_at: string | null;
    revoked_at: string | null;
    status: string;
  }[]
): string {
  const escape = (value: unknown): string => {
    const text = value === null || value === undefined ? '' : String(value);
    return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const lines = [LEDGER_CSV_HEADER.join(',')];
  for (const row of rows) {
    lines.push(LEDGER_CSV_HEADER.map((field) => escape(row[field])).join(','));
  }
  return `${lines.join('\n')}\n`;
}
