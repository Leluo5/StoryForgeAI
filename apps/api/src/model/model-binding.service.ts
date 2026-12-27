import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional
} from '@nestjs/common';
import { DataSource, QueryFailedError } from 'typeorm';
import { randomUUID } from 'node:crypto';
import type { ListModelBindingsQuery, ModelBinding, UpsertModelBindingInput } from '@storyforge/contracts';
import { modelBuiltInFunctionKeys, modelInstanceFunctionKeys } from '@storyforge/contracts';
import { ModelBindingEntity } from '../database/model-binding.entity';
import { ModelEntity } from '../database/model.entity';
import { WorkEntity } from '../database/work.entity';
import { AgentEntity } from '../database/agent.entity';
import { WorkflowEntity } from '../database/workflow.entity';
import { AuditService } from '../revision/audit.service';

// ───────────────────────────── 实体 ↔ 契约映射 ─────────────────────────────

function toBinding(entity: ModelBindingEntity): ModelBinding {
  return {
    id: entity.id,
    author_id: entity.author_id,
    scope: entity.scope as ModelBinding['scope'],
    work_id: entity.work_id,
    function_key: entity.function_key,
    target_id: entity.target_id,
    model_catalog_id: entity.model_catalog_id,
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString()
  };
}

// ───────────────────────────── 目标归属校验 ─────────────────────────────

/**
 * 校验绑定目标的作者归属，防止把他人作品 / Agent / 工作流绑定到当前作者名下。
 * 作品、Agent、工作流均按「作者隔离」口径：不存在或不属于当前作者一律 404。
 */
async function assertTargetOwned(dataSource: DataSource, authorId: string, scope: string, input: UpsertModelBindingInput): Promise<void> {
  if (scope === 'work' || (scope === 'function' && input.work_id)) {
    const workId = scope === 'work' ? input.work_id : input.work_id;
    const owned = await dataSource.getRepository(WorkEntity).createQueryBuilder('w')
      .where('w.id = :workId', { workId })
      .andWhere('w.author_id = :authorId', { authorId })
      .getExists();
    if (!owned) throw new NotFoundException({ code: 'MODEL_BINDING_CONFLICT', message: '作品不存在或不属于当前作者' });
  }
  if (scope === 'function' && input.target_id) {
    const isAgent = (modelInstanceFunctionKeys as readonly string[]).includes(input.function_key ?? '') && input.function_key === 'agent';
    const isWorkflow = input.function_key === 'workflow';
    if (isAgent) {
      const owned = await dataSource.getRepository(AgentEntity).createQueryBuilder('a')
        .where('a.id = :targetId', { targetId: input.target_id })
        .andWhere('a.author_id = :authorId', { authorId })
        .getExists();
      if (!owned) throw new NotFoundException({ code: 'MODEL_BINDING_CONFLICT', message: 'Agent 不存在或不属于当前作者' });
    } else if (isWorkflow) {
      const owned = await dataSource.getRepository(WorkflowEntity).createQueryBuilder('wf')
        .where('wf.id = :targetId', { targetId: input.target_id })
        .andWhere('wf.author_id = :authorId', { authorId })
        .getExists();
      if (!owned) throw new NotFoundException({ code: 'MODEL_BINDING_CONFLICT', message: '工作流不存在或不属于当前作者' });
    } else {
      throw new BadRequestException({ code: 'MODEL_BINDING_CONFLICT', message: '实例绑定仅支持 agent / workflow' });
    }
  }
}

/**
 * 唯一键冲突（部分唯一索引）映射为结构化 409。
 * 兜底：服务层预检查已覆盖多数场景；并发写入撞唯一索引时统一映射，避免抛裸 QueryFailedError。
 */
function isUniqueConflict(error: unknown): boolean {
  return error instanceof QueryFailedError && /duplicate key value violates unique constraint/i.test((error as QueryFailedError).message);
}

@Injectable()
export class ModelBindingService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Optional() private readonly auditService?: AuditService
  ) {}

  // ═══════════════════════════════════════════════════════════════════
  // 查询
  // ═══════════════════════════════════════════════════════════════════

  /**
   * 列出当前作者的绑定（scope / work_id / function_key / target_id 过滤 + 分页）。
   */
  async listBindings(
    authorId: string,
    query: ListModelBindingsQuery
  ): Promise<{ bindings: ModelBinding[]; total: number; page: number; page_size: number }> {
    const page = query.page ?? 1;
    const pageSize = query.page_size ?? 20;
    const qb = this.dataSource.getRepository(ModelBindingEntity).createQueryBuilder('b')
      .where('b.author_id = :authorId', { authorId });

    if (query.scope) qb.andWhere('b.scope = :scope', { scope: query.scope });
    if (query.work_id) qb.andWhere('b.work_id = :workId', { workId: query.work_id });
    if (query.function_key) qb.andWhere('b.function_key = :functionKey', { functionKey: query.function_key });
    if (query.target_id) qb.andWhere('b.target_id = :targetId', { targetId: query.target_id });

    const [entities, total] = await qb
      .orderBy('b.created_at', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();

    return { bindings: entities.map(toBinding), total, page, page_size: pageSize };
  }

  // ═══════════════════════════════════════════════════════════════════
  // 创建 / 更新（幂等 upsert）
  // ═══════════════════════════════════════════════════════════════════

  /**
   * 创建或更新绑定（按 scope 的键位 upsert）。
   * - global / knowledge_agent：author 唯一；
   * - work：work 唯一；
   * - function + target：author + function_key + target 唯一；
   * - function + work：work + function_key 唯一。
   * model_catalog_id 必须是当前作者启用中的模型；已停用返回 409 MODEL_DISABLED。
   */
  async upsertModelBinding(authorId: string, input: UpsertModelBindingInput): Promise<ModelBinding> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(ModelBindingEntity);
      const modelRepo = manager.getRepository(ModelEntity);

      // 1) 校验模型目录条目：存在 + 当前作者 + 启用
      const model = await modelRepo.findOneBy({ id: input.model_catalog_id, author_id: authorId });
      if (!model) throw new NotFoundException({ code: 'MODEL_NOT_FOUND', message: '模型不存在或不属于当前作者' });
      if (model.status !== 'active') throw new ConflictException({ code: 'MODEL_DISABLED', message: '只能绑定启用中的模型' });

      // 2) 校验目标归属（作品 / Agent / 工作流）
      await assertTargetOwned(this.dataSource, authorId, input.scope, input);

      // 3) 按 scope 求唯一键，找既有行做 upsert
      const where = this.scopeWhere(authorId, input);
      const existing = await repo.findOneBy(where);

      const entity = existing ?? repo.create();
      if (!existing) {
        entity.id = randomUUID();
        entity.author_id = authorId;
        entity.scope = input.scope;
        entity.work_id = input.work_id ?? null;
        entity.function_key = input.function_key ?? null;
        entity.target_id = input.target_id ?? null;
      }
      entity.model_catalog_id = input.model_catalog_id;

      try {
        await manager.save(entity);
      } catch (error) {
        if (isUniqueConflict(error)) {
          throw new ConflictException({ code: 'MODEL_BINDING_CONFLICT', message: '同范围绑定已存在' });
        }
        throw error;
      }

      // 4) 审计（新建/更新区分；detail 不含任何凭据）
      await this.auditService?.record(
        authorId,
        existing ? 'model_binding_update' : 'model_binding_create',
        'ai_model_binding',
        entity.id,
        { scope: entity.scope, model_catalog_id: entity.model_catalog_id },
        entity.work_id ?? undefined,
        manager
      );

      return toBinding(entity);
    });
  }

  /** 按 scope 构造唯一键查询条件（对齐部分唯一索引） */
  private scopeWhere(authorId: string, input: UpsertModelBindingInput): Record<string, string | null> {
    switch (input.scope) {
      case 'global':
        return { author_id: authorId, scope: 'global' };
      case 'knowledge_agent':
        return { author_id: authorId, scope: 'knowledge_agent' };
      case 'work':
        return { work_id: input.work_id!, scope: 'work' };
      case 'function': {
        const isInstance = (modelInstanceFunctionKeys as readonly string[]).includes(input.function_key ?? '');
        if (isInstance) {
          return { author_id: authorId, function_key: input.function_key!, target_id: input.target_id!, scope: 'function' };
        }
        return { work_id: input.work_id!, function_key: input.function_key!, scope: 'function' };
      }
      default:
        throw new BadRequestException({ code: 'MODEL_BINDING_CONFLICT', message: '不支持的绑定作用域' });
    }
  }

  // ═══════════════════════════════════════════════════════════════════
  // 删除
  // ═══════════════════════════════════════════════════════════════════

  /**
   * 解除绑定（作者隔离，非作者一律 404）。
   */
  async deleteBinding(authorId: string, bindingId: string): Promise<{ deleted: true; id: string }> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(ModelBindingEntity);
      const entity = await repo.findOneBy({ id: bindingId, author_id: authorId });
      if (!entity) throw new NotFoundException({ code: 'MODEL_BINDING_CONFLICT', message: '绑定不存在或不属于当前作者' });

      await this.auditService?.record(
        authorId,
        'model_binding_delete',
        'ai_model_binding',
        entity.id,
        { scope: entity.scope, model_catalog_id: entity.model_catalog_id },
        entity.work_id ?? undefined,
        manager
      );

      await repo.remove(entity);
      return { deleted: true, id: bindingId };
    });
  }

  // ─── 内置功能键导出（供解析服务复用）───

  /** 作品内内置功能键集合（不含 agent / workflow 实例键） */
  static builtInFunctionKeys(): readonly string[] {
    return modelBuiltInFunctionKeys;
  }
}
