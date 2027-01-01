import {
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  UnprocessableEntityException
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, type QueryRunner } from 'typeorm';
import {
  RUNTIME_FLAG_BINDINGS,
  RUNTIME_FLAG_SENSITIVE_KEYS,
  assertRuntimeFlagBindings,
  type RuntimeFlagEffectiveItem,
  type RuntimeFlagAuditsQuery,
  type RuntimeFlagAuditsResponse,
  type RuntimeFlagLedgerRow,
  type RuntimeFlagReloadResponse,
  type RuntimeFlagUpsertRequest,
  type RuntimeFlagsEffective,
  type RuntimeFlagForceEnvResponse
} from '@storyforge/contracts';
import { env } from '../config/env';
import {
  buildEffectiveFlags,
  indexRuntimeFlagRows,
  ledgerStatus,
  resolveRuntimeFlag,
  toRuntimeFlagRow,
  validateRuntimeFlagMutation,
  type RuntimeFlagContext,
  type RuntimeFlagRow,
  type RuntimeFlagSnapshot
} from './runtime-flags.logic';

// 运行态开关服务（技术方案 v1.0 §3.2 / §四 / §五）：
// - 进程内快照 + TTL（RUNTIME_FLAGS_TTL_MS，默认 5000ms）+ single-flight 重建；
// - RUNTIME_FLAGS_ENABLED=false 时**完全不查库**，isEnabled 直接返回 env（回归门槛）；
// - 读失败沿用上一份快照（无快照则 env），记审计 reload + 原因，绝不把异常抛给业务；
// - 写路径：create / revoke 与审计同事务（审计只插不改），写后立即失效快照。
const RELOAD_FLAG_KEY = '*';

interface RebuildOutcome {
  snapshot: RuntimeFlagSnapshot;
  error: string | null;
}

export interface RuntimeFlagActor {
  id: string;
  role: string;
}

/**
 * QueryRunner 对 INSERT/UPDATE/DELETE ... RETURNING 返回的是 [rows, affectedRows]，
 * 与 DataSource.query 的「直接返回 rows」不同；统一解包，避免把数组当行对象。
 */
function unwrapRows<T>(result: unknown): T[] {
  if (Array.isArray(result) && Array.isArray(result[0])) return result[0] as T[];
  return Array.isArray(result) ? (result as T[]) : [];
}

@Injectable()
export class RuntimeFlagsService implements OnModuleInit {
  private readonly logger = new Logger('RuntimeFlagsService');
  private snapshot: RuntimeFlagSnapshot | null = null;
  private inflight: Promise<RuntimeFlagSnapshot> | null = null;
  private version = 0;
  private forcedEnv = false;
  private lastError: string | null = null;

  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  /** 启动自检（B7/C2）：绑定表不变量 + env 键必须真实存在于 env schema，失败即启动失败 */
  onModuleInit(): void {
    assertRuntimeFlagBindings();
    const missing = RUNTIME_FLAG_BINDINGS
      .filter((binding) => binding.envKey !== null && !(binding.envKey in env))
      .map((binding) => binding.envKey);
    if (missing.length > 0) {
      throw new Error(`运行态开关绑定表引用了不存在的 env 键：${missing.join('、')}`);
    }
  }

  /** 业务侧唯一入口：行为开关判断（86 处调用点最终都换成它） */
  async isEnabled(flagKey: string, context: RuntimeFlagContext = {}): Promise<boolean> {
    if (!env.RUNTIME_FLAGS_ENABLED || this.forcedEnv) return this.readEnvFlag(flagKey);
    const snapshot = await this.currentSnapshot();
    const resolved = resolveRuntimeFlag(snapshot.index, flagKey, context);
    return resolved ? resolved.value : this.readEnvFlag(flagKey);
  }

  /** GET /runtime-flags/effective（§3.3）：当前作者上下文的生效快照 + 告警 */
  async getEffective(authorId: string): Promise<RuntimeFlagsEffective> {
    const generatedAt = new Date().toISOString();
    const effective = await this.resolveEffective({ authorId });
    return {
      enabled: effective.enabled,
      version: effective.version,
      generated_at: generatedAt,
      forced_env: effective.forcedEnv,
      flags: effective.built.flags,
      warnings: effective.built.warnings
    };
  }

  /**
   * 运维指标用（07 T5.1 `collab.runtime_flag_warnings`）：系统视角的 effective 告警数。
   * 不带作者 / 作品上下文——作者级与作品级覆盖不参与解析，只反映全局覆盖、非法行与 force-env。
   * 关闭态不查库，与 getEffective 关闭态同值：只剩 env 派生的提示性告警（敏感开关开启、无前端开关的能力键开启）。
   * 与 getEffective 走同一构建函数，告警口径不另起一套。
   */
  async countWarningsForSystem(): Promise<number> {
    return (await this.resolveEffective({})).built.warnings.length;
  }

  /** effective 的公共部分：关闭态不查库、不建快照；开启态取当前快照（读失败由快照层降级，不抛到业务） */
  private async resolveEffective(context: RuntimeFlagContext): Promise<{
    enabled: boolean;
    version: number;
    forcedEnv: boolean;
    built: ReturnType<typeof buildEffectiveFlags>;
  }> {
    if (!env.RUNTIME_FLAGS_ENABLED) {
      return {
        enabled: false,
        version: this.version,
        forcedEnv: false,
        built: buildEffectiveFlags(this.emptySnapshot(this.version), context, {
          envReading: (flagKey) => this.readEnvFlag(flagKey),
          forcedEnv: false
        })
      };
    }
    const snapshot = await this.currentSnapshot();
    return {
      enabled: true,
      version: snapshot.version,
      forcedEnv: this.forcedEnv,
      built: buildEffectiveFlags(snapshot, context, {
        envReading: (flagKey) => this.readEnvFlag(flagKey),
        forcedEnv: this.forcedEnv
      })
    };
  }

  /** effective 的单键便捷读取（管理端/调试用） */
  async getEffectiveValue(authorId: string, flagKey: string): Promise<RuntimeFlagEffectiveItem | undefined> {
    const effective = await this.getEffective(authorId);
    return effective.flags.find((flag) => flag.flag_key === flagKey);
  }

  /** POST /runtime-flags/reload：立即失效并重建，不重启进程（§3.3） */
  async reload(actor: RuntimeFlagActor | null, reason?: string): Promise<RuntimeFlagReloadResponse> {
    if (!env.RUNTIME_FLAGS_ENABLED) {
      return { reloaded: false, version: this.version, rows: 0, invalid_rows: 0, error: null };
    }
    const outcome = await this.rebuildSnapshot();
    await this.writeAuditSafe({
      flag_key: RELOAD_FLAG_KEY,
      action: 'reload',
      scope_type: null,
      scope_id: null,
      enabled: null,
      percent: null,
      reason: outcome.error
        ? `${reason?.trim() || '手动 reload'}（失败，沿用上一份快照：${outcome.error}）`
        : reason?.trim() || '手动 reload（显式失效快照）',
      actor
    });
    return {
      reloaded: outcome.error === null,
      version: outcome.snapshot.version,
      rows: outcome.snapshot.rows,
      invalid_rows: outcome.snapshot.invalid.length,
      error: outcome.error
    };
  }

  /** POST /runtime-flags/force-env：本进程强制回 env，直到重启（§5.3 应急） */
  async forceEnv(actor: RuntimeFlagActor | null, reason: string): Promise<RuntimeFlagForceEnvResponse> {
    this.forcedEnv = true;
    this.invalidate();
    await this.writeAuditSafe({
      flag_key: RELOAD_FLAG_KEY,
      action: 'force_env',
      scope_type: null,
      scope_id: null,
      enabled: null,
      percent: null,
      reason,
      actor
    });
    return { forced_env: true, version: this.version };
  }

  /** 测试/诊断用：清空内存态（不写审计） */
  resetMemory(): void {
    this.snapshot = null;
    this.inflight = null;
    this.forcedEnv = false;
    this.lastError = null;
  }

  isForcedEnv(): boolean {
    return this.forcedEnv;
  }

  /** PUT：写入覆盖值（同作用域已有生效行则就地更新），与审计同事务 */
  async upsert(row: RuntimeFlagUpsertRequest, actor: RuntimeFlagActor): Promise<RuntimeFlagLedgerRow> {
    const now = new Date();
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      const activeSensitiveKeys = await this.readActiveSensitiveKeys(runner);
      const validation = validateRuntimeFlagMutation(row, {
        now,
        sensitiveTtlHours: env.RUNTIME_FLAGS_SENSITIVE_TTL_HOURS,
        activeSensitiveKeys
      });
      if (!validation.ok) {
        if (validation.status === 409) {
          throw new ConflictException({ code: validation.code, message: validation.message });
        }
        throw new UnprocessableEntityException({ code: validation.code, message: validation.message });
      }
      const normalized = validation.normalized;
      const existingRows = unwrapRows<{ id: string }>(
        await runner.query(
          `SELECT id FROM runtime_flags
            WHERE flag_key = $1 AND scope_type = $2 AND scope_id IS NOT DISTINCT FROM $3 AND revoked_at IS NULL
            FOR UPDATE`,
          [row.flag_key, row.scope_type, normalized.scope_id]
        )
      );

      let persisted: RuntimeFlagRow;
      if (existingRows[0]) {
        const updated = unwrapRows<Record<string, unknown>>(
          await runner.query(
            `UPDATE runtime_flags
                SET enabled = $2, percent = $3, reason = $4, expires_at = $5
              WHERE id = $1
              RETURNING *`,
            [existingRows[0].id, row.enabled, normalized.percent, row.reason, normalized.expires_at]
          )
        );
        persisted = toRuntimeFlagRow(updated[0]!);
      } else {
        const inserted = unwrapRows<Record<string, unknown>>(
          await runner.query(
            `INSERT INTO runtime_flags
               (id, flag_key, scope_type, scope_id, enabled, percent, reason, created_by, expires_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING *`,
            [
              randomUUID(),
              row.flag_key,
              row.scope_type,
              normalized.scope_id,
              row.enabled,
              normalized.percent,
              row.reason,
              actor.id,
              normalized.expires_at
            ]
          )
        );
        persisted = toRuntimeFlagRow(inserted[0]!);
      }

      await runner.query(
        `INSERT INTO runtime_flag_audits
           (id, flag_key, action, scope_type, scope_id, enabled, percent, reason, actor_id, actor_role, source)
         VALUES ($1, $2, 'create', $3, $4, $5, $6, $7, $8, $9, 'api')`,
        [
          randomUUID(),
          persisted.flag_key,
          persisted.scope_type,
          persisted.scope_id,
          persisted.enabled,
          persisted.percent,
          row.reason,
          actor.id,
          actor.role
        ]
      );
      await runner.commitTransaction();
      this.invalidate();
      return this.toLedgerRow(persisted);
    } catch (error) {
      await runner.rollbackTransaction().catch(() => undefined);
      if (this.isUniqueViolation(error)) {
        throw new ConflictException({
          code: 'RUNTIME_FLAG_CONFLICT',
          message: '同一作用域已存在生效中的覆盖，请先吊销或换一个作用域'
        });
      }
      throw error;
    } finally {
      await runner.release();
    }
  }

  /** DELETE /runtime-flags/:id：吊销（不删行），与审计同事务；已吊销幂等返回 */
  async revoke(id: string, reason: string, actor: RuntimeFlagActor): Promise<RuntimeFlagLedgerRow> {
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      const rows = unwrapRows<Record<string, unknown>>(
        await runner.query(`SELECT * FROM runtime_flags WHERE id = $1 FOR UPDATE`, [id])
      );
      const existing = rows[0] ? toRuntimeFlagRow(rows[0]) : null;
      if (!existing) {
        throw new NotFoundException({ code: 'RUNTIME_FLAG_NOT_FOUND', message: `覆盖行不存在：${id}` });
      }
      if (existing.revoked_at) {
        await runner.commitTransaction();
        return this.toLedgerRow(existing);
      }
      const updated = unwrapRows<Record<string, unknown>>(
        await runner.query(`UPDATE runtime_flags SET revoked_at = now() WHERE id = $1 RETURNING *`, [id])
      );
      const persisted = toRuntimeFlagRow(updated[0]!);
      await runner.query(
        `INSERT INTO runtime_flag_audits
           (id, flag_key, action, scope_type, scope_id, enabled, percent, reason, actor_id, actor_role, source)
         VALUES ($1, $2, 'revoke', $3, $4, $5, $6, $7, $8, $9, 'api')`,
        [
          randomUUID(),
          persisted.flag_key,
          persisted.scope_type,
          persisted.scope_id,
          persisted.enabled,
          persisted.percent,
          reason,
          actor.id,
          actor.role
        ]
      );
      await runner.commitTransaction();
      this.invalidate();
      return this.toLedgerRow(persisted);
    } catch (error) {
      await runner.rollbackTransaction().catch(() => undefined);
      throw error;
    } finally {
      await runner.release();
    }
  }

  /** GET /runtime-flags/ledger：台账即 runtime_flags 全量（含已吊销/已到期） */
  async ledger(): Promise<RuntimeFlagLedgerRow[]> {
    const rows = (await this.dataSource.query(
      `SELECT * FROM runtime_flags ORDER BY created_at DESC, id DESC`
    )) as Record<string, unknown>[];
    return rows.map((row) => this.toLedgerRow(toRuntimeFlagRow(row)));
  }

  /** GET /runtime-flags/audits：只读分页（审计只插不改，无写端点） */
  async audits(query: RuntimeFlagAuditsQuery): Promise<RuntimeFlagAuditsResponse> {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (query.flag_key) {
      params.push(query.flag_key);
      conditions.push(`flag_key = $${params.length}`);
    }
    if (query.from) {
      params.push(query.from);
      conditions.push(`created_at >= $${params.length}`);
    }
    if (query.to) {
      params.push(query.to);
      conditions.push(`created_at <= $${params.length}`);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const totals = (await this.dataSource.query(
      `SELECT count(*)::int AS total FROM runtime_flag_audits ${where}`,
      params
    )) as { total: number }[];
    const pageParams = [...params, query.limit, query.offset];
    const rows = (await this.dataSource.query(
      `SELECT id, flag_key, action, scope_type, scope_id, enabled, percent, reason, actor_id, actor_role, source, created_at
         FROM runtime_flag_audits ${where}
        ORDER BY created_at DESC, id DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      pageParams
    )) as Record<string, unknown>[];
    return {
      rows: rows.map((row) => ({
        id: String(row.id),
        flag_key: String(row.flag_key),
        action: row.action as RuntimeFlagAuditsResponse['rows'][number]['action'],
        scope_type: (row.scope_type ?? null) as RuntimeFlagAuditsResponse['rows'][number]['scope_type'],
        scope_id: row.scope_id === null || row.scope_id === undefined ? null : String(row.scope_id),
        enabled: row.enabled === null || row.enabled === undefined ? null : row.enabled === true,
        percent: row.percent === null || row.percent === undefined ? null : Number(row.percent),
        reason: row.reason === null || row.reason === undefined ? null : String(row.reason),
        actor_id: row.actor_id === null || row.actor_id === undefined ? null : String(row.actor_id),
        actor_role: row.actor_role === null || row.actor_role === undefined ? null : String(row.actor_role),
        source: row.source as RuntimeFlagAuditsResponse['rows'][number]['source'],
        created_at: new Date(row.created_at as string).toISOString()
      })),
      total: totals[0]?.total ?? 0,
      limit: query.limit,
      offset: query.offset
    };
  }

  /** 写后失效：下一次读取立即重建（PUT/DELETE 后不重启即可生效的来源） */
  invalidate(): void {
    this.snapshot = null;
  }

  private async currentSnapshot(): Promise<RuntimeFlagSnapshot> {
    if (this.snapshot && this.snapshot.expiresAt > Date.now()) return this.snapshot;
    if (!this.inflight) {
      this.inflight = this.rebuildSnapshot()
        .then((outcome) => outcome.snapshot)
        .finally(() => {
          this.inflight = null;
        });
    }
    return this.inflight;
  }

  private async rebuildSnapshot(): Promise<RebuildOutcome> {
    let rows: Record<string, unknown>[] | null = null;
    let error: string | null = null;
    try {
      rows = (await this.dataSource.query(
        `SELECT * FROM runtime_flags
          WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`
      )) as Record<string, unknown>[];
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }

    if (rows === null) {
      // §5.2：读失败沿用上一份快照；无快照则 env 默认。绝不抛错到业务。
      this.lastError = error;
      this.logger.warn(`运行态开关快照重建失败，沿用上一份：${error}`);
      if (this.snapshot) {
        this.snapshot = { ...this.snapshot, expiresAt: Date.now() + this.ttlMs() };
        return { snapshot: this.snapshot, error };
      }
      const fallback = this.emptySnapshot(this.version);
      this.snapshot = fallback;
      await this.writeAuditSafe({
        flag_key: RELOAD_FLAG_KEY,
        action: 'reload',
        scope_type: null,
        scope_id: null,
        enabled: null,
        percent: null,
        reason: `快照重建失败，回落 env：${error}`,
        actor: null
      });
      return { snapshot: fallback, error };
    }

    const now = new Date();
    const built = indexRuntimeFlagRows(rows.map(toRuntimeFlagRow), now);
    this.version += 1;
    this.lastError = null;
    this.snapshot = {
      version: this.version,
      loadedAt: now.getTime(),
      expiresAt: now.getTime() + this.ttlMs(),
      index: built.index,
      invalid: built.invalid,
      rows: built.active.length
    };
    return { snapshot: this.snapshot, error: null };
  }

  private emptySnapshot(version: number): RuntimeFlagSnapshot {
    return {
      version,
      loadedAt: Date.now(),
      expiresAt: Date.now() + this.ttlMs(),
      index: { byKey: new Map() },
      invalid: [],
      rows: 0
    };
  }

  private ttlMs(): number {
    return env.RUNTIME_FLAGS_TTL_MS;
  }

  private readEnvFlag(flagKey: string): boolean {
    return (env as unknown as Record<string, unknown>)[flagKey] === true;
  }

  private async readActiveSensitiveKeys(runner: QueryRunner): Promise<string[]> {
    const rows = unwrapRows<{ flag_key: string }>(
      await runner.query(
        `SELECT DISTINCT flag_key FROM runtime_flags
          WHERE enabled = true AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())
            AND flag_key = ANY($1::text[])`,
        [RUNTIME_FLAG_SENSITIVE_KEYS as readonly string[]]
      )
    );
    return rows.map((row) => row.flag_key);
  }

  private async writeAuditSafe(input: {
    flag_key: string;
    action: 'create' | 'revoke' | 'force_env' | 'reload';
    scope_type: string | null;
    scope_id: string | null;
    enabled: boolean | null;
    percent: number | null;
    reason: string;
    actor: RuntimeFlagActor | null;
  }): Promise<void> {
    try {
      await this.dataSource.query(
        `INSERT INTO runtime_flag_audits
           (id, flag_key, action, scope_type, scope_id, enabled, percent, reason, actor_id, actor_role, source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          randomUUID(),
          input.flag_key,
          input.action,
          input.scope_type,
          input.scope_id,
          input.enabled,
          input.percent,
          input.reason,
          input.actor?.id ?? null,
          input.actor?.role ?? null,
          input.actor ? 'api' : 'cli'
        ]
      );
    } catch (error) {
      // 审计写失败不阻断业务（读路径本来就在降级），但必须在日志里留痕
      this.logger.warn(`运行态开关审计写入失败（${input.action}）：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private toLedgerRow(row: RuntimeFlagRow): RuntimeFlagLedgerRow {
    return {
      id: row.id,
      flag_key: row.flag_key,
      scope_type: row.scope_type,
      scope_id: row.scope_id,
      percent: row.percent,
      enabled: row.enabled,
      reason: row.reason,
      created_by: row.created_by,
      created_at: row.created_at.toISOString(),
      expires_at: row.expires_at ? row.expires_at.toISOString() : null,
      revoked_at: row.revoked_at ? row.revoked_at.toISOString() : null,
      status: ledgerStatus(row, new Date())
    };
  }

  private isUniqueViolation(error: unknown): boolean {
    return typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505';
  }
}
