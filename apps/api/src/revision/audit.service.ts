import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { randomUUID } from 'node:crypto';
import type { ListAuditLogsQuery, ListAuditLogsResponse } from '@storyforge/contracts';
import { AuditLogEntity } from '../database/audit-log.entity';
import { WorkEntity } from '../database/work.entity';

export interface AuditDetail {
  [key: string]: unknown;
}

function toAuditLog(entity: AuditLogEntity): ListAuditLogsResponse['audit_logs'][number] {
  return {
    id: entity.id,
    actor_id: entity.actor_id,
    action: entity.action,
    target_type: entity.target_type,
    target_id: entity.target_id,
    work_id: entity.work_id,
    detail: entity.detail,
    created_at: entity.created_at.toISOString()
  };
}

@Injectable()
export class AuditService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  /**
   * 写审计日志，仅追加不更新。
   * 敏感操作：revision_accept / revision_reject / version_rollback /
   * todo_status / comment_resolve / 迁移 / 权限。
   * @param workId 所属作品（双写 work_id 列 + detail.work_id 保留兼容旧读路径；无作品归属时为空）
   */
  async record(
    actorId: string | null,
    action: string,
    targetType: string,
    targetId: string | null,
    detail: AuditDetail,
    workId?: string,
    manager?: EntityManager
  ): Promise<AuditLogEntity> {
    const repository = (manager ?? this.dataSource).getRepository(AuditLogEntity);
    const log = repository.create();
    log.id = randomUUID();
    log.actor_id = actorId;
    log.action = action;
    log.target_type = targetType;
    log.target_id = targetId;
    log.work_id = workId ?? null;
    log.detail = workId ? { ...detail, work_id: workId } : detail;
    return repository.save(log);
  }

  /**
   * 作品内审计日志查询（§3.6）：actor/action/target_type/时间范围过滤 + 分页。
   * 只读——写审计由服务层内部调用 record()，不暴露业务写接口。
   * 作品过滤：work_id 列（T1.2 列化后可与 created_at 共用索引；detail 里的同名字段保留兼容）。
   * 归属：先校验作品属于 authorId，跨作者一律 404（与修订 / 评论 / 待办越权口径一致，不泄露存在性）。
   */
  async query(authorId: string, workId: string, query: ListAuditLogsQuery): Promise<ListAuditLogsResponse> {
    await this.assertOwnedWork(authorId, workId);
    const page = query.page ?? 1;
    const pageSize = query.page_size ?? 20;
    const qb = this.dataSource.getRepository(AuditLogEntity).createQueryBuilder('audit')
      .where('audit.work_id = :workId', { workId });
    if (query.actor_id) qb.andWhere('audit.actor_id = :actorId', { actorId: query.actor_id });
    if (query.action) qb.andWhere('audit.action = :action', { action: query.action });
    if (query.target_type) qb.andWhere('audit.target_type = :targetType', { targetType: query.target_type });
    if (query.from) qb.andWhere('audit.created_at >= :from', { from: new Date(query.from) });
    if (query.to) qb.andWhere('audit.created_at <= :to', { to: new Date(query.to) });
    const [auditLogs, total] = await qb
      .orderBy('audit.created_at', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();
    return { audit_logs: auditLogs.map(toAuditLog), total, page, page_size: pageSize };
  }

  /** 作品归属校验：不存在与不属于当前作者一律 404，避免泄露他人作品是否存在 */
  private async assertOwnedWork(authorId: string, workId: string): Promise<void> {
    const owned = await this.dataSource.getRepository(WorkEntity).createQueryBuilder('work')
      .where('work.id = :workId', { workId })
      .andWhere('work.author_id = :authorId', { authorId })
      .getExists();
    if (!owned) throw new NotFoundException('Work not found');
  }
}
