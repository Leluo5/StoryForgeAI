import { ConflictException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import { randomUUID } from 'node:crypto';
import type { CreateModelInput, UpdateModelInput, Model, ModelListItem } from '@storyforge/contracts';
import { ModelEntity } from '../database/model.entity';
import { ModelConnectionEntity } from '../database/model-connection.entity';
import { AuditService } from '../revision/audit.service';

// ───────────────────────────── 实体 ↔ 契约映射 ─────────────────────────────

/**
 * 实体 → 契约模型。
 * input_price / output_price 为 numeric(12,4)，TypeORM 映射为 string，契约要求 number，用 Number() 转换。
 */
function toModel(entity: ModelEntity): Model {
  return {
    id: entity.id,
    author_id: entity.author_id,
    name: entity.name,
    provider: entity.provider as Model['provider'],
    model_id: entity.model_id,
    context_window: entity.context_window,
    supports_tools: entity.supports_tools,
    supports_vision: entity.supports_vision,
    input_price: Number(entity.input_price),
    output_price: Number(entity.output_price),
    currency: entity.currency,
    status: entity.status as Model['status'],
    sort_order: entity.sort_order,
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString()
  };
}

/** 批量读取 cURL 连接元数据（model_catalog_id → { connection_type, summary }），供列表补全 */
async function loadConnectionMetaMap(
  dataSource: DataSource,
  modelCatalogIds: string[]
): Promise<Map<string, { connection_type: string; summary: ModelListItem['connection_summary'] }>> {
  const map = new Map<string, { connection_type: string; summary: ModelListItem['connection_summary'] }>();
  if (modelCatalogIds.length === 0) return map;
  const conns = await dataSource.getRepository(ModelConnectionEntity).findBy({
    model_catalog_id: In(modelCatalogIds)
  });
  for (const conn of conns) {
    map.set(conn.model_catalog_id, {
      connection_type: conn.connection_type,
      summary: conn.summary
    });
  }
  return map;
}

@Injectable()
export class ModelService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    // P0：审计写入（@Optional 保持既有单测 new ModelService(dataSource) 兼容；Nest 注入 AuditService）
    @Optional() private readonly auditService?: AuditService
  ) {}

  // ═══════════════════════════════════════════════════════════════════
  // 列表 / 详情
  // ═══════════════════════════════════════════════════════════════════

  /**
   * 列出作者的全部模型：keyword（name ILIKE）+ status 过滤 + 分页。
   * 排序：sort_order ASC（小的在前），同权重按 created_at DESC。
   * P2b：批量补连接元数据（connection_type + 脱敏摘要），普通条目为 provider 且无摘要。
   */
  async listModels(
    authorId: string,
    query: { keyword?: string; status?: string; page?: number; page_size?: number }
  ): Promise<{ models: ModelListItem[]; total: number; page: number; page_size: number }> {
    const page = query.page ?? 1;
    const pageSize = query.page_size ?? 20;

    const qb = this.dataSource
      .getRepository(ModelEntity)
      .createQueryBuilder('m')
      .where('m.author_id = :authorId', { authorId });

    if (query.status) {
      qb.andWhere('m.status = :status', { status: query.status });
    }
    if (query.keyword) {
      qb.andWhere('m.name ILIKE :keyword', { keyword: `%${query.keyword}%` });
    }

    const [entities, total] = await qb
      .orderBy('m.sort_order', 'ASC')
      .addOrderBy('m.created_at', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();

    const models = entities.map(toModel);
    const metaMap = await loadConnectionMetaMap(
      this.dataSource,
      models.map((m) => m.id)
    );
    const listModels: ModelListItem[] = models.map((m) => {
      const meta = metaMap.get(m.id);
      if (meta) {
        return { ...m, connection_type: meta.connection_type as ModelListItem['connection_type'], connection_summary: meta.summary as ModelListItem['connection_summary'] };
      }
      return { ...m, connection_type: 'provider' };
    });

    return { models: listModels, total, page, page_size: pageSize };
  }

  /**
   * 获取单个模型详情。
   */
  async getModel(authorId: string, modelId: string): Promise<Model> {
    const entity = await this.dataSource.getRepository(ModelEntity).findOneBy({
      id: modelId,
      author_id: authorId
    });
    if (!entity) throw new NotFoundException({ code: 'MODEL_NOT_FOUND', message: '模型不存在' });
    return toModel(entity);
  }

  // ═══════════════════════════════════════════════════════════════════
  // 创建 / 更新 / 删除
  // ═══════════════════════════════════════════════════════════════════

  /**
   * 创建模型：同作者 model_id 唯一（预检查，避免撞唯一约束抛裸 QueryFailedError）。
   */
  async createModel(authorId: string, input: CreateModelInput): Promise<Model> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(ModelEntity);
      // 同作者能力标识唯一：预检查
      const dup = await repo.findOneBy({ author_id: authorId, model_id: input.model_id });
      if (dup) throw new ConflictException({ code: 'MODEL_DUPLICATE_ID', message: '同模型标识已存在' });

      const entity = repo.create();
      entity.id = randomUUID();
      entity.author_id = authorId;
      entity.name = input.name;
      entity.provider = input.provider ?? 'other';
      entity.model_id = input.model_id;
      entity.context_window = input.context_window ?? 0;
      entity.supports_tools = input.supports_tools ?? false;
      entity.supports_vision = input.supports_vision ?? false;
      entity.input_price = String(input.input_price ?? 0);
      entity.output_price = String(input.output_price ?? 0);
      entity.currency = input.currency ?? 'USD';
      entity.status = input.status ?? 'active';
      entity.sort_order = input.sort_order ?? 0;

      await manager.save(entity);
      // P0：审计创建（模型为账号级资源，无作品归属）
      await this.auditService?.record(authorId, 'model_create', 'ai_model', entity.id, {
        name: entity.name,
        provider: entity.provider,
        model_id: entity.model_id,
        status: entity.status
      }, undefined, manager);
      return toModel(entity);
    });
  }

  /**
   * 更新模型：白名单字段 + 同 model_id 预检查（排除自身）。
   * status 仅 active/disabled（契约已约束，无 archived）。
   */
  async updateModel(authorId: string, modelId: string, input: UpdateModelInput): Promise<Model> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(ModelEntity);
      const entity = await repo.findOneBy({ id: modelId, author_id: authorId });
      if (!entity) throw new NotFoundException({ code: 'MODEL_NOT_FOUND', message: '模型不存在' });

      if (input.model_id !== undefined) {
        if (input.model_id !== entity.model_id) {
          const dup = await repo.findOneBy({ author_id: authorId, model_id: input.model_id });
          if (dup && dup.id !== modelId) {
            throw new ConflictException({ code: 'MODEL_DUPLICATE_ID', message: '同模型标识已存在' });
          }
        }
        entity.model_id = input.model_id;
      }
      if (input.name !== undefined) entity.name = input.name;
      if (input.provider !== undefined) entity.provider = input.provider;
      if (input.context_window !== undefined) entity.context_window = input.context_window;
      if (input.supports_tools !== undefined) entity.supports_tools = input.supports_tools;
      if (input.supports_vision !== undefined) entity.supports_vision = input.supports_vision;
      if (input.input_price !== undefined) entity.input_price = String(input.input_price);
      if (input.output_price !== undefined) entity.output_price = String(input.output_price);
      if (input.currency !== undefined) entity.currency = input.currency;
      if (input.status !== undefined) entity.status = input.status;
      if (input.sort_order !== undefined) entity.sort_order = input.sort_order;

      await manager.save(entity);
      // P0：审计更新（记录变更字段名，不回显敏感值）
      await this.auditService?.record(authorId, 'model_update', 'ai_model', entity.id, {
        changed: Object.keys(input),
        status: entity.status
      }, undefined, manager);
      return toModel(entity);
    });
  }

  /**
   * 删除模型：直接硬删（静态目录资源，无归档/回滚，不校验引用）。
   */
  async deleteModel(authorId: string, modelId: string): Promise<{ deleted: true; id: string }> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(ModelEntity);
      const entity = await repo.findOneBy({ id: modelId, author_id: authorId });
      if (!entity) throw new NotFoundException({ code: 'MODEL_NOT_FOUND', message: '模型不存在' });

      // P0：审计删除（记录被删标识，不回显敏感值）
      await this.auditService?.record(authorId, 'model_delete', 'ai_model', entity.id, {
        name: entity.name,
        model_id: entity.model_id
      }, undefined, manager);

      await repo.remove(entity);
      return { deleted: true, id: modelId };
    });
  }
}
