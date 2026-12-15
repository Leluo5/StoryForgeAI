import { ConflictException, Inject, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import {
  getFeatureSettingDefinition,
  type FeatureSettingValue,
  type FeatureSettingsSnapshot,
  type UpdateFeatureSettingsRequest
} from '@storyforge/contracts';
import { AuditService } from '../revision/audit.service';
import {
  buildFeatureSettingsSnapshot,
  diffFeatureSettingOverrides,
  findFeatureSettingPairViolation,
  validateFeatureSettingPatch,
  type FeatureSettingFailure
} from './feature-settings.logic';

// W28 T03 功能设置服务（技术方案 v0.2 §4.2 / §5 / §6.1）：
// - 读取：默认 + 覆盖，按 hard_max 钳制；作者级 60 秒内存缓存，写后立即失效；
// - 写入：单条列级 UPDATE（不触碰站点设置其他列），校验在写前完成，任一键失败整体不落库；
// - 删除：单项覆盖回默认，幂等；locked 拒绝，pending_wire 的历史覆盖允许清理；
// - 审计：target_type='site_config'，detail 记 key / old / new，不记敏感值。
// 写入只经 site_config.feature_settings 列，绝不整实体 save（技术方案 §4.2 风险 2）。

const CACHE_TTL_MS = 60_000;
const AUDIT_TARGET_TYPE = 'site_config';
const AUDIT_ACTION_UPDATE = 'feature_settings_update';
const AUDIT_ACTION_DELETE = 'feature_settings_delete';

interface SiteConfigRecord {
  id: string | null;
  overrides: Record<string, FeatureSettingValue>;
}

interface CachedSnapshot {
  snapshot: FeatureSettingsSnapshot;
  expiresAt: number;
}

function throwFailure(failure: FeatureSettingFailure): never {
  const payload = { code: failure.code, message: failure.message };
  if (failure.status === 409) throw new ConflictException(payload);
  throw new UnprocessableEntityException(payload);
}

@Injectable()
export class FeatureSettingsService {
  private readonly cache = new Map<string, CachedSnapshot>();

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  /** 当前作者的面板快照：65 项定义 + 生效值 + 覆盖值（60 秒缓存） */
  async getSnapshot(authorId: string): Promise<FeatureSettingsSnapshot> {
    const cached = this.cache.get(authorId);
    if (cached && cached.expiresAt > Date.now()) return cached.snapshot;
    const record = await this.readRecord(authorId);
    const snapshot = buildFeatureSettingsSnapshot(record.overrides);
    this.cache.set(authorId, { snapshot, expiresAt: Date.now() + CACHE_TTL_MS });
    return snapshot;
  }

  /** 供服务端消费方读取单个生效值；未注册或已废弃返回 undefined */
  async getEffectiveValue(authorId: string, key: string): Promise<FeatureSettingValue | undefined> {
    const definition = getFeatureSettingDefinition(key);
    if (!definition || definition.deprecated) return undefined;
    const snapshot = await this.getSnapshot(authorId);
    return snapshot.values[key] ?? definition.default;
  }

  /** 写后失效：本实例立即重读，其他实例最多 60 秒旧值（技术方案 §6.1） */
  invalidate(authorId: string): void {
    this.cache.delete(authorId);
  }

  /** PUT：写入覆盖值（单条 UPDATE 原子提交），返回写入后的快照 */
  async update(authorId: string, input: UpdateFeatureSettingsRequest): Promise<FeatureSettingsSnapshot> {
    const record = await this.readRecord(authorId);
    const validation = validateFeatureSettingPatch(input.values, { advanced: input.advanced === true });
    if (!validation.ok) throwFailure(validation.failure);

    const merged = { ...record.overrides, ...validation.normalized };
    const pairViolation = findFeatureSettingPairViolation(merged);
    if (pairViolation) throwFailure(pairViolation);

    const changes = diffFeatureSettingOverrides(record.overrides, merged);
    const id = await this.persistOverrides(authorId, merged);
    this.invalidate(authorId);

    for (const change of changes) {
      await this.audit.record(authorId, AUDIT_ACTION_UPDATE, AUDIT_TARGET_TYPE, id, {
        key: change.key,
        old: change.old,
        new: change.new
      });
    }
    return this.getSnapshot(authorId);
  }

  /** DELETE：删除单项覆盖回默认；不存在时幂等返回当前快照 */
  async remove(authorId: string, key: string): Promise<FeatureSettingsSnapshot> {
    const definition = getFeatureSettingDefinition(key);
    if (!definition || definition.deprecated) {
      throwFailure({ status: 422, code: 'FEATURE_SETTING_UNKNOWN', message: `未知设置项：${key}` });
    }
    if (definition.level === 'locked') {
      throwFailure({ status: 409, code: 'FEATURE_SETTING_READONLY', message: `设置项已锁定：${key}` });
    }

    const record = await this.readRecord(authorId);
    if (!(key in record.overrides)) return this.getSnapshot(authorId);

    const previous = record.overrides[key] as FeatureSettingValue;
    const next = { ...record.overrides };
    delete next[key];
    const id = await this.persistOverrides(authorId, next);
    this.invalidate(authorId);

    await this.audit.record(authorId, AUDIT_ACTION_DELETE, AUDIT_TARGET_TYPE, id, {
      key,
      old: previous,
      new: definition.default
    });
    return this.getSnapshot(authorId);
  }

  private async readRecord(authorId: string): Promise<SiteConfigRecord> {
    const rows = (await this.dataSource.query(
      'SELECT id, feature_settings FROM site_config WHERE author_id = $1',
      [authorId]
    )) as { id: string; feature_settings: Record<string, unknown> | null }[];
    const row = rows[0];
    // 只保留注册表内的标量：未知键与对象/数组/null 不回写，避免脏数据在后续 PUT 中被再次持久化
    const overrides: Record<string, FeatureSettingValue> = {};
    for (const [key, value] of Object.entries(row?.feature_settings ?? {})) {
      if (!getFeatureSettingDefinition(key)) continue;
      if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string') {
        overrides[key] = value;
      }
    }
    return { id: row?.id ?? null, overrides };
  }

  /** 列级 UPDATE（无记录则 upsert），不触碰 site_name / llm_config / platform_credentials */
  private async persistOverrides(
    authorId: string,
    overrides: Record<string, FeatureSettingValue>
  ): Promise<string | null> {
    const rows = (await this.dataSource.query(
      `INSERT INTO site_config (id, author_id, feature_settings)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (author_id) DO UPDATE
         SET feature_settings = EXCLUDED.feature_settings,
             updated_at = now()
       RETURNING id`,
      [randomUUID(), authorId, JSON.stringify(overrides)]
    )) as { id: string }[];
    return rows[0]?.id ?? null;
  }
}
