import { Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type {
  ModelLegacyReportItem,
  ModelLegacyReportResponse,
  ModelLegacyUnmatchedReason
} from '@storyforge/contracts';
import { AgentEntity } from '../database/agent.entity';
import { WorkflowEntity } from '../database/workflow.entity';
import { SiteConfigEntity } from '../database/site-config.entity';
import { ModelEntity } from '../database/model.entity';

/**
 * 旧配置迁移报告服务（模型配置中心 P4，§5/§6.1）。
 *
 * 只读报告：按作者列出旧模型值（agent.model_id / workflow.llm_config.model / site_config.llm_config.model），
 * 逐项与模型目录（作者 + model_id）匹配，给出匹配状态与未匹配原因。
 *
 * 匹配口径（与 ModelResolutionService 旧配置兜底一致）：
 * - 仅当旧值为「字符串类型」时收为候选（含空串；非字符串 / 缺失不产出 item，视为未配置）；
 * - 空串 → legacy_value_invalid；
 * - 目录按 (author_id, model_id) 精确匹配：命中且 active → matched，命中但非 active → model_inactive，
 *   目录无该 model_id → model_id_not_found。
 *
 * 本服务不写库、不记审计、不自动创建绑定（作者确认后经绑定 upsert 创建）。
 */
@Injectable()
export class ModelLegacyReportService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  async buildLegacyReport(authorId: string): Promise<ModelLegacyReportResponse> {
    const [agents, workflows, site, catalog] = await Promise.all([
      this.dataSource.getRepository(AgentEntity).find({ where: { author_id: authorId } }),
      this.dataSource.getRepository(WorkflowEntity).find({ where: { author_id: authorId } }),
      this.dataSource.getRepository(SiteConfigEntity).findOneBy({ author_id: authorId }),
      this.dataSource.getRepository(ModelEntity).find({ where: { author_id: authorId } })
    ]);

    // 目录 model_id → 条目（ai_models 有 UNIQUE(author_id, model_id)，同作者同 model_id 至多一条）
    const catalogByModelId = new Map<string, ModelEntity>();
    for (const model of catalog) catalogByModelId.set(model.model_id, model);

    const items: ModelLegacyReportItem[] = [];

    // agent 源
    for (const agent of agents) {
      if (typeof agent.model_id !== 'string') continue;
      items.push(this.matchItem(authorId, agent.id, 'agent', agent.model_id, agent.name, catalogByModelId));
    }

    // workflow 源
    for (const wf of workflows) {
      const model = wf.llm_config?.model;
      if (typeof model !== 'string') continue;
      items.push(this.matchItem(authorId, wf.id, 'workflow', model, wf.name, catalogByModelId));
    }

    // global 源（site_config 每作者唯一；label 固定 null）
    const globalModel = site?.llm_config?.model;
    if (typeof globalModel === 'string') {
      items.push(this.matchItem(authorId, 'global', 'global', globalModel, null, catalogByModelId));
    }

    // 排序：source（agent → global → workflow）→ id 升序
    const sourceOrder: Record<string, number> = { agent: 0, global: 1, workflow: 2 };
    items.sort((a, b) => {
      const sa = sourceOrder[a.source] ?? 99;
      const sb = sourceOrder[b.source] ?? 99;
      if (sa !== sb) return sa - sb;
      return a.id.localeCompare(b.id);
    });

    const matchedCount = items.filter((item) => item.match_status === 'matched').length;
    return { items, matched_count: matchedCount, unmatched_count: items.length - matchedCount };
  }

  /** 构造单个报告项（匹配状态 + 未匹配原因） */
  private matchItem(
    authorId: string,
    id: string,
    source: ModelLegacyReportItem['source'],
    legacyModelId: string,
    label: string | null,
    catalogByModelId: Map<string, ModelEntity>
  ): ModelLegacyReportItem {
    // 空串 / 空白串 → 无效旧值
    if (legacyModelId === '') {
      return this.unmatchedItem(id, source, legacyModelId, label, 'legacy_value_invalid');
    }

    const model = catalogByModelId.get(legacyModelId);
    if (!model) {
      return this.unmatchedItem(id, source, legacyModelId, label, 'model_id_not_found');
    }
    if (model.status !== 'active') {
      return this.unmatchedItem(id, source, legacyModelId, label, 'model_inactive');
    }
    // 匹配成功（authorId 已在目录查询中隔离，此处仅作类型收窄）
    void authorId;
    return {
      id,
      source,
      legacy_model_id: legacyModelId,
      label,
      match_status: 'matched',
      matched_catalog_id: model.id,
      matched_model_id: model.model_id,
      unmatched_reason: null
    };
  }

  private unmatchedItem(
    id: string,
    source: ModelLegacyReportItem['source'],
    legacyModelId: string,
    label: string | null,
    reason: ModelLegacyUnmatchedReason
  ): ModelLegacyReportItem {
    return {
      id,
      source,
      legacy_model_id: legacyModelId,
      label,
      match_status: 'unmatched',
      matched_catalog_id: null,
      matched_model_id: null,
      unmatched_reason: reason
    };
  }
}
