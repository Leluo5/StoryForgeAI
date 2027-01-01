import { Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource, EntityTarget, ObjectLiteral } from 'typeorm';
import { env } from '../config/env';
import { AuditLogEntity } from '../database/audit-log.entity';
import { NotificationEntity } from '../database/notification.entity';
import { VersionSnapshotEntity } from '../database/version-snapshot.entity';
import { AuditService } from '../revision/audit.service';
import { ROLLBACK_POST_SNAPSHOT_NOTE, ROLLBACK_PRE_SNAPSHOT_NOTE } from '../revision/snapshot-notes';

// 07 协作与治理批次 4（T4.1 / T4.3）· 协作保留期清理（只出脚本，不接入请求路径；不内置定时，部署者用 cron 包裹）
// 策略（D-7=A；快照保护口径经维护人 2027-01-01 确认）：
//   - audit_logs：created_at 早于保留期（默认 365 天）分批删除
//   - notifications：未读早于 90 天（按 created_at）、已读早于 30 天（按 read_at）分批删除
//   - version_snapshots：每章保留最近 N 个「可裁剪」快照（默认 50）。以下快照永不清理、也不占配额：
//       手动快照（change_type=manual）、回滚前 / 回滚后快照（note 标记）、回滚目标快照
//       （audit_logs.action=version_rollback 的 detail.chapter_id + target_version_no）、
//       当前 chapter.version 对应快照、关联修订集仍进行中（pending / partially_resolved）的快照
//   - 顺序固定：先统计 → 先写 audit_cleanup 审计（计划条数 + 时间窗）→ 再分批删除（每批 ≤ batchSize，
//     单次 ≤ perRunLimit，按 audit_logs → notifications → version_snapshots 依次分配额度）
//   - 0 = 关闭该类清理（结果里列入 skipped）；无可删行时不写审计，避免 cron 每日空跑留痕
//   - 幂等：无状态、无锁，重跑只会命中尚未删除的行
//   - 全部 SQL 为字面量 + 参数绑定（常量也走参数），不拼接任何输入；
//     「每章最近 N 个」在进程内按章排序（候选只取 id / chapter_id / version_no 三列，体量可控）
//   - 已知边界：回滚目标依赖 version_rollback 审计行识别；该审计行本身超过审计保留期被清理后，
//     若目标快照不属于其它保护类别，会在之后的运行中按窗口裁剪（回滚目标通常为手动快照，仍受保护）

export interface CollabRetentionConfig {
  /** 审计保留天数（按 created_at）；0 = 关闭 */
  auditRetentionDays: number;
  /** 未读通知保留天数（按 created_at）；0 = 关闭未读清理 */
  notificationRetentionDays: number;
  /** 已读通知保留天数（按 read_at）；0 = 关闭已读清理 */
  notificationReadRetentionDays: number;
  /** 每章保留的最近可裁剪快照数；0 = 关闭快照清理 */
  versionSnapshotKeep: number;
  /** 单批删除行数 */
  batchSize: number;
  /** 单次运行最多删除行数（三类合计）；0 = 本次不删 */
  perRunLimit: number;
}

export function resolveCollabRetentionConfig(source: typeof env = env): CollabRetentionConfig {
  return {
    auditRetentionDays: Number(source.COLLAB_AUDIT_RETENTION_DAYS ?? 365),
    notificationRetentionDays: Number(source.COLLAB_NOTIFICATION_RETENTION_DAYS ?? 90),
    notificationReadRetentionDays: Number(source.COLLAB_NOTIFICATION_READ_RETENTION_DAYS ?? 30),
    versionSnapshotKeep: Number(source.COLLAB_VERSION_SNAPSHOT_KEEP ?? 50),
    batchSize: Number(source.COLLAB_RETENTION_BATCH_SIZE ?? 5000),
    perRunLimit: Number(source.COLLAB_RETENTION_PER_RUN_LIMIT ?? 100_000)
  };
}

export type CollabRetentionConfigProvider = (source: typeof env) => CollabRetentionConfig;

export type CollabRetentionTable = 'audit_logs' | 'notifications' | 'version_snapshots';

export interface CollabRetentionResult {
  audit_deleted: number;
  notifications_deleted: number;
  snapshots_deleted: number;
  total_deleted: number;
  /** 按配置关闭（键为 0）的类别 */
  skipped: CollabRetentionTable[];
}

interface SnapshotCandidate {
  id: string;
  chapter_id: string;
  version_no: number;
}

const DAY_MS = 86_400_000;

// SQL 中不再出现字面量：固定值全部走参数绑定
const SNAPSHOT_MANUAL_TYPE = 'manual';
const SNAPSHOT_EMPTY_NOTE = '';
// revision_sets.status 的库级取值：pending / partially_resolved / resolved；前两个为「进行中」
const REVISION_STATUS_PENDING = 'pending';
const REVISION_STATUS_PARTIALLY_RESOLVED = 'partially_resolved';
const AUDIT_ACTION_VERSION_ROLLBACK = 'version_rollback';
const AUDIT_TARGET_REVISION_SET = 'revision_set';

function daysAgo(now: Date, days: number): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

/** 回滚审计 detail → `chapter_id:version_no` 键；字段缺失或类型不符的行忽略 */
function rollbackTargetKey(detail: unknown): string | null {
  if (typeof detail !== 'object' || detail === null) return null;
  const record = detail as { chapter_id?: unknown; target_version_no?: unknown };
  if (typeof record.chapter_id !== 'string' || typeof record.target_version_no !== 'number') return null;
  return `${record.chapter_id}:${record.target_version_no}`;
}

@Injectable()
export class CollabRetentionService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService,
    @Optional() private readonly configProvider: CollabRetentionConfigProvider = resolveCollabRetentionConfig
  ) {}

  /** 幂等重跑友好：无状态、无锁，重复调用只会命中尚未删除的行 */
  async run(): Promise<CollabRetentionResult> {
    const config = this.configProvider(env);
    const now = new Date();
    const skipped: CollabRetentionTable[] = [];
    if (config.auditRetentionDays <= 0) skipped.push('audit_logs');
    if (config.notificationRetentionDays <= 0 && config.notificationReadRetentionDays <= 0) skipped.push('notifications');
    if (config.versionSnapshotKeep <= 0) skipped.push('version_snapshots');
    let budget = Math.max(0, config.perRunLimit);

    // ① 先统计（受单次上限约束，顺序 audit_logs → notifications → version_snapshots）
    const planned = { audit_logs: 0, notifications: 0, version_snapshots: 0 };
    if (!skipped.includes('audit_logs')) {
      planned.audit_logs = Math.min(budget, await this.countAudit(daysAgo(now, config.auditRetentionDays)));
      budget -= planned.audit_logs;
    }
    if (!skipped.includes('notifications')) {
      planned.notifications = Math.min(
        budget,
        await this.countNotifications(
          daysAgo(now, config.notificationRetentionDays),
          daysAgo(now, config.notificationReadRetentionDays)
        )
      );
      budget -= planned.notifications;
    }
    // 快照候选在删除审计之前算好：回滚目标依赖的审计行可能在本轮被清理
    const prunableSnapshots = skipped.includes('version_snapshots')
      ? []
      : await this.planSnapshots(config.versionSnapshotKeep);
    if (!skipped.includes('version_snapshots')) {
      planned.version_snapshots = Math.min(budget, prunableSnapshots.length);
    }

    if (planned.audit_logs + planned.notifications + planned.version_snapshots === 0) {
      return { audit_deleted: 0, notifications_deleted: 0, snapshots_deleted: 0, total_deleted: 0, skipped };
    }

    // ② 清理审计之前先留痕：系统审计行 created_at = now，不在删除窗口内
    await this.audit.record(null, 'audit_cleanup', 'audit_log', null, {
      retention_days: {
        audit_logs: config.auditRetentionDays,
        notifications_unread: config.notificationRetentionDays,
        notifications_read: config.notificationReadRetentionDays
      },
      version_snapshot_keep: config.versionSnapshotKeep,
      window: {
        audit_before: daysAgo(now, config.auditRetentionDays).toISOString(),
        notification_unread_before: daysAgo(now, config.notificationRetentionDays).toISOString(),
        notification_read_before: daysAgo(now, config.notificationReadRetentionDays).toISOString()
      },
      planned,
      skipped
    });

    // ③ 分批删除（每类按计划条数收口）
    const auditDeleted = await this.deleteInBatches(planned.audit_logs, config.batchSize, async (size) =>
      this.deleteByIds(
        AuditLogEntity,
        await this.selectAuditIds(daysAgo(now, config.auditRetentionDays), size)
      )
    );
    const notificationsDeleted = await this.deleteInBatches(planned.notifications, config.batchSize, async (size) =>
      this.deleteByIds(
        NotificationEntity,
        await this.selectNotificationIds(
          daysAgo(now, config.notificationRetentionDays),
          daysAgo(now, config.notificationReadRetentionDays),
          size
        )
      )
    );
    let snapshotsDeleted = 0;
    for (let offset = 0; offset < planned.version_snapshots; offset += config.batchSize) {
      const slice = prunableSnapshots.slice(offset, Math.min(offset + config.batchSize, planned.version_snapshots));
      snapshotsDeleted += await this.deleteByIds(VersionSnapshotEntity, slice);
    }

    return {
      audit_deleted: auditDeleted,
      notifications_deleted: notificationsDeleted,
      snapshots_deleted: snapshotsDeleted,
      total_deleted: auditDeleted + notificationsDeleted + snapshotsDeleted,
      skipped
    };
  }

  private async deleteInBatches(limit: number, batchSize: number, removeBatch: (size: number) => Promise<number>): Promise<number> {
    let deleted = 0;
    for (;;) {
      if (deleted >= limit) break;
      const size = Math.min(batchSize, limit - deleted);
      const affected = await removeBatch(size);
      deleted += affected;
      // 不足一批即收口（并发下计划内的行已被别的运行删掉时也会在这里停下）
      if (affected < size) break;
    }
    return deleted;
  }

  private async deleteByIds(entity: EntityTarget<ObjectLiteral>, ids: string[]): Promise<number> {
    if (ids.length === 0) return 0;
    const result = await this.dataSource
      .getRepository(entity)
      .createQueryBuilder()
      .delete()
      .where('id IN (:...ids)', { ids })
      .execute();
    return result.affected ?? 0;
  }

  private async countAudit(cutoff: Date): Promise<number> {
    const rows = (await this.dataSource.query(
      'SELECT count(*)::int AS count FROM audit_logs WHERE created_at < $1',
      [cutoff]
    )) as Array<{ count: number }>;
    return rows[0]?.count ?? 0;
  }

  private async selectAuditIds(cutoff: Date, size: number): Promise<string[]> {
    const rows = (await this.dataSource.query(
      'SELECT id FROM audit_logs WHERE created_at < $1 ORDER BY created_at, id LIMIT $2',
      [cutoff, size]
    )) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  private async countNotifications(unreadCutoff: Date, readCutoff: Date): Promise<number> {
    const rows = (await this.dataSource.query(
      'SELECT count(*)::int AS count FROM notifications WHERE (read_at IS NULL AND created_at < $1) OR (read_at IS NOT NULL AND read_at < $2)',
      [unreadCutoff, readCutoff]
    )) as Array<{ count: number }>;
    return rows[0]?.count ?? 0;
  }

  private async selectNotificationIds(unreadCutoff: Date, readCutoff: Date, size: number): Promise<string[]> {
    const rows = (await this.dataSource.query(
      'SELECT id FROM notifications WHERE (read_at IS NULL AND created_at < $1) OR (read_at IS NOT NULL AND read_at < $2) ORDER BY created_at, id LIMIT $3',
      [unreadCutoff, readCutoff, size]
    )) as Array<{ id: string }>;
    return rows.map((row) => row.id);
  }

  /** 回滚目标集合：audit_logs(action=version_rollback) 的 detail，键为 `chapter_id:version_no` */
  private async loadRollbackTargets(): Promise<Set<string>> {
    const rows = (await this.dataSource.query(
      'SELECT detail FROM audit_logs WHERE action = $1 AND target_type = $2',
      [AUDIT_ACTION_VERSION_ROLLBACK, AUDIT_TARGET_REVISION_SET]
    )) as Array<{ detail: unknown }>;
    const keys = new Set<string>();
    for (const row of rows) {
      const key = rollbackTargetKey(row.detail);
      if (key !== null) keys.add(key);
    }
    return keys;
  }

  /** 候选快照：已排除手动 / 回滚 note / 进行中修订集（pending、partially_resolved）/ 当前版本四类保护；回滚目标在进程内排除 */
  private async loadSnapshotCandidates(): Promise<SnapshotCandidate[]> {
    return (await this.dataSource.query(
      `SELECT s.id, s.chapter_id, s.version_no
       FROM version_snapshots s
       LEFT JOIN chapters c ON c.id = s.chapter_id
       LEFT JOIN revision_sets rs ON rs.id = s.revision_set_id
       WHERE s.change_type <> $1
         AND COALESCE(s.note, $2) NOT IN ($3, $4)
         AND (rs.status IS NULL OR rs.status NOT IN ($5, $6))
         AND (c.version IS NULL OR s.version_no <> c.version)`,
      [
        SNAPSHOT_MANUAL_TYPE,
        SNAPSHOT_EMPTY_NOTE,
        ROLLBACK_PRE_SNAPSHOT_NOTE,
        ROLLBACK_POST_SNAPSHOT_NOTE,
        REVISION_STATUS_PENDING,
        REVISION_STATUS_PARTIALLY_RESOLVED
      ]
    )) as SnapshotCandidate[];
  }

  /** 可裁剪快照 id（已排序，确定性）：候选按章分组、version_no 倒序，窗口 keep 之外的部分 */
  private async planSnapshots(keep: number): Promise<string[]> {
    const targets = await this.loadRollbackTargets();
    const byChapter = new Map<string, SnapshotCandidate[]>();
    for (const candidate of await this.loadSnapshotCandidates()) {
      if (targets.has(`${candidate.chapter_id}:${candidate.version_no}`)) continue;
      const list = byChapter.get(candidate.chapter_id);
      if (list) list.push(candidate);
      else byChapter.set(candidate.chapter_id, [candidate]);
    }
    const prunable: string[] = [];
    for (const list of byChapter.values()) {
      list.sort((a, b) => b.version_no - a.version_no);
      for (const candidate of list.slice(keep)) prunable.push(candidate.id);
    }
    return prunable.sort();
  }
}
