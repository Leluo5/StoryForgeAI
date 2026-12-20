import { Injectable, Logger, NotFoundException, ConflictException, BadRequestException, Inject } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { randomUUID } from 'node:crypto';
import type {
  Agent,
  AgentListItem,
  AiToolListItem,
  AgentSummary,
  CreateAgentInput,
  UpdateAgentInput,
  UpdateToolInput,
  ListAgentsResponse,
  ListToolsResponse,
  GetAgentDetailResponse,
  CreateAgentV2Input,
  UpdateAgentV2Input,
  ListAgentsV2Query,
  AgentVersionSummary,
  AgentStatusV2
} from '@storyforge/contracts';
import { validateAgentIdentity } from '@storyforge/contracts';
import { AgentEntity } from '../database/agent.entity';
import { AiToolEntity } from '../database/ai-tool.entity';
import { KnowledgeToolBindingEntity } from '../database/knowledge-tool-binding.entity';
import { AuditService } from '../revision/audit.service';
import { AgentVersionService } from './agent-version.service';
import { AgentProvisionService } from './agent-provision.service';
import { AgentGroupService } from './agent-group.service';
import { FlowProgressService } from './flow-progress.service';
import { normalizeModelConfig } from './model-config';
import { resolveCharacterId } from './agent-character-identity';
import { isKnowledgeBindableAgent, isKnowledgeToolId } from './knowledge-bindable';

const logger = new Logger('AgentService');

// ───────────────────────────── 实体 ↔ 契约映射 ─────────────────────────────

function toAgent(entity: AgentEntity): Agent {
  return {
    id: entity.id,
    author_id: entity.author_id,
    name: entity.name,
    platform: entity.platform as Agent['platform'],
    platform_config: entity.platform_config ?? {},
    model_id: entity.model_id,
    model_config: normalizeModelConfig(entity.model_config),
    status: entity.status as Agent['status'],
    is_default: entity.is_default,
    // 功能描述（V2 实体已有字段；V1 契约映射补齐）
    description: entity.description ?? '',
    // RA-0 §3.6：查询响应暴露角色身份（未匹配/非角色 Agent 为 null）
    character_id: entity.character_id ?? null,
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString()
  };
}

function toAgentSummary(entity: AgentEntity): AgentSummary {
  return {
    id: entity.id,
    name: entity.name,
    platform: entity.platform as AgentSummary['platform'],
    model_id: entity.model_id,
    status: entity.status as AgentSummary['status']
  };
}

function toToolListItem(
  entity: AiToolEntity,
  boundAgent: AgentEntity | null,
  // 有效绑定 Agent：知识库工具取作者级绑定（可能是 null），写作工具沿用 ai_tools.agent_id
  effectiveAgentId: string | null = entity.agent_id
): AiToolListItem {
  return {
    id: entity.id,
    tool_id: entity.tool_id,
    name: entity.name,
    description: entity.description,
    agent_id: effectiveAgentId,
    enabled: entity.enabled,
    created_at: entity.created_at.toISOString(),
    updated_at: entity.updated_at.toISOString(),
    bound_agent: boundAgent ? toAgentSummary(boundAgent) : null,
    group: isKnowledgeToolId(entity.tool_id) ? 'knowledge' : 'writing'
  };
}

function toAgentListItem(entity: AgentEntity, boundToolCount: number): AgentListItem {
  return {
    ...toAgent(entity),
    bound_tool_count: boundToolCount,
    knowledge_tool_bindable: isKnowledgeBindableAgent(entity)
  };
}

@Injectable()
export class AgentService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly auditService: AuditService,
    @Inject(AgentVersionService) private readonly versionService: AgentVersionService,
    @Inject(AgentProvisionService) private readonly provisionService: AgentProvisionService,
    @Inject(AgentGroupService) private readonly groupService: AgentGroupService,
    @Inject(FlowProgressService) private readonly flowProgressService: FlowProgressService
  ) {}

  /**
   * 确保作者有默认 Agent：无任何 Agent 时懒创建默认 Mock Agent 并绑定全部启用工具。
   * 并发安全：唯一部分索引 uq_ai_agents_author_default 兜底（同作者同刻仅一个默认）。
   * 返回该作者的默认 Agent（不存在时新建）。
   */
  async ensureDefaultAgent(authorId: string): Promise<AgentEntity> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(AgentEntity);
      const existing = await repo
        .createQueryBuilder('agent')
        .where('agent.author_id = :authorId', { authorId })
        .andWhere('agent.is_default = true')
        .getOne();
      if (existing) return existing;

      // 作者无默认 Agent → 创建默认 Mock Agent
      const anyAgent = await repo.findOneBy({ author_id: authorId });
      if (anyAgent) {
        // 已有 Agent 但无默认 → 提升第一个为默认（避免重复创建）
        anyAgent.is_default = true;
        await manager.save(anyAgent);
        return anyAgent;
      }

      const agent = repo.create();
      agent.id = randomUUID();
      agent.author_id = authorId;
      agent.name = '默认创作 Agent';
      agent.platform = 'mock';
      agent.model_id = 'mock-default';
      agent.model_config = { temperature: 0.7, max_tokens: 2048 };
      agent.status = 'active';
      agent.is_default = true;
      await manager.save(agent).catch((err: { code?: string }) => {
        // 并发撞唯一部分索引 → 已有默认，读回
        if (err?.code === '23505') return;
        throw err;
      });

      // 绑定全部启用工具到默认 Agent（保证缺配置不中断）
      const tools = await manager.getRepository(AiToolEntity).find({ where: { enabled: true } });
      for (const tool of tools) {
        if (!tool.agent_id) {
          tool.agent_id = agent.id;
          await manager.save(tool);
        }
      }
      return agent;
    });
  }

  /** 列出作者全部 Agent（含有效绑定工具数：写作工具 + 本人知识库绑定） */
  async listAgents(authorId: string): Promise<ListAgentsResponse> {
    const agents = await this.dataSource.getRepository(AgentEntity)
      .createQueryBuilder('agent')
      .where('agent.author_id = :authorId', { authorId })
      .orderBy('agent.created_at', 'ASC')
      .getMany();
    const tools = await this.dataSource.getRepository(AiToolEntity).find();
    const bindings = await this.resolveToolBindings(authorId, tools);
    const counts = new Map<string, number>();
    for (const { agentId } of bindings.values()) {
      if (agentId) counts.set(agentId, (counts.get(agentId) ?? 0) + 1);
    }
    const items: AgentListItem[] = agents.map((agent) => toAgentListItem(agent, counts.get(agent.id) ?? 0));
    return { agents: items };
  }

  /** 获取单个 Agent 详情（含已绑定工具列表，知识库工具按作者绑定表统计） */
  async getAgentDetail(authorId: string, agentId: string): Promise<GetAgentDetailResponse> {
    const repo = this.dataSource.getRepository(AgentEntity);
    const agent = await repo.findOneBy({ id: agentId, author_id: authorId });
    if (!agent) throw new NotFoundException('Agent not found');

    const tools = await this.dataSource.getRepository(AiToolEntity).find();
    const bindings = await this.resolveToolBindings(authorId, tools);
    const boundTools = tools.filter((tool) => bindings.get(tool.tool_id)?.agentId === agent.id);
    const boundToolItems: AiToolListItem[] = boundTools.map((tool) => {
      const binding = bindings.get(tool.tool_id)!;
      return toToolListItem(tool, binding.agent, binding.agentId);
    });
    return {
      agent: toAgentListItem(agent, boundTools.length),
      tools: boundToolItems
    };
  }

  /** 创建 Agent（默认互斥：is_default=true 时清掉其他默认） */
  async createAgent(authorId: string, input: CreateAgentInput): Promise<{ agent: Agent }> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(AgentEntity);
      const dup = await repo.findOneBy({ author_id: authorId, name: input.name });
      if (dup) throw new ConflictException({ message: 'Agent name already exists' });

      const agent = repo.create();
      agent.id = randomUUID();
      agent.author_id = authorId;
      agent.name = input.name;
      agent.platform = input.platform ?? 'mock';
      agent.platform_config = input.platform_config ?? {};
      agent.model_id = input.model_id;
      agent.model_config = normalizeModelConfig(input.model_config ?? {});
      agent.status = 'active';
      agent.is_default = input.is_default ?? false;
      // F1 扩展：Coze 导入可携带 description/kind/source/scope/project_id（均可选，普通创建不受影响）
      if (input.description !== undefined) agent.description = input.description;
      if (input.kind !== undefined) agent.kind = input.kind;
      if (input.source !== undefined) agent.source = input.source;
      if (input.scope !== undefined) agent.scope = input.scope;
      if (input.project_id !== undefined) agent.project_id = input.project_id;
      // 若设为默认或作者首个 Agent，清掉其他默认
      if (agent.is_default) await this.clearOtherDefaults(manager, authorId);
      agent.version_no = 1;
      await manager.save(agent);
      // 初始版本快照（独立表，事务内；与 V2 创建保持一致）
      await this.versionService.appendVersion(
        agent.id, 1, 'create', '创建 Agent', this.versionService.buildSnapshot(agent), manager
      );
      await this.auditService.record(authorId, 'agent_create', 'ai_agent', agent.id, {
        name: agent.name,
        platform: agent.platform
      });
      return { agent: toAgent(agent) };
    });
  }

  /** 更新 Agent（默认互斥 + 软删状态机） */
  async updateAgent(authorId: string, agentId: string, input: UpdateAgentInput): Promise<{ agent: Agent }> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(AgentEntity);
      const agent = await repo.findOneBy({ id: agentId, author_id: authorId });
      if (!agent) throw new NotFoundException('Agent not found');

      if (input.name !== undefined && input.name !== agent.name) {
        const dup = await repo.findOneBy({ author_id: authorId, name: input.name });
        if (dup && dup.id !== agentId) throw new ConflictException({ message: 'Agent name already exists' });
        agent.name = input.name;
      }
      if (input.platform !== undefined) agent.platform = input.platform;
      if (input.platform_config !== undefined) agent.platform_config = input.platform_config;
      if (input.model_id !== undefined) agent.model_id = input.model_id;
      if (input.model_config !== undefined) agent.model_config = normalizeModelConfig(input.model_config);
      if (input.status !== undefined) {
        // 不允许禁用默认 Agent（至少保留一个可用执行者）
        if (input.status === 'disabled' && agent.is_default) {
          throw new ConflictException({ message: 'Cannot disable the default agent' });
        }
        agent.status = input.status;
      }
      if (input.is_default !== undefined) {
        if (input.is_default && !agent.is_default) await this.clearOtherDefaults(manager, authorId);
        agent.is_default = input.is_default;
      }
      await manager.save(agent);
      await this.auditService.record(authorId, 'agent_update', 'ai_agent', agent.id, {
        fields: Object.keys(input)
      });
      return { agent: toAgent(agent) };
    });
  }

  /** 删除 Agent（软删=disabled；若绑定工具则解绑，SET NULL） */
  async deleteAgent(authorId: string, agentId: string): Promise<{ ok: boolean }> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(AgentEntity);
      const agent = await repo.findOneBy({ id: agentId, author_id: authorId });
      if (!agent) throw new NotFoundException('Agent not found');
      if (agent.is_default) throw new ConflictException({ message: 'Cannot delete the default agent' });

      agent.status = 'disabled';
      await manager.save(agent);
      // 解绑绑定此 Agent 的工具
      await manager.getRepository(AiToolEntity)
        .createQueryBuilder()
        .update()
        .set({ agent_id: null })
        .where('agent_id = :agentId', { agentId })
        .execute();
      // 知识库工具的作者级绑定同样解绑（保留行=显式解绑，解析回落系统兜底）
      await manager.getRepository(KnowledgeToolBindingEntity)
        .createQueryBuilder()
        .update()
        .set({ agent_id: null })
        .where('agent_id = :agentId', { agentId })
        .execute();
      await this.auditService.record(authorId, 'agent_delete', 'ai_agent', agent.id, {
        name: agent.name
      });
      return { ok: true };
    });
  }

  /** 列出全部工具（含有效绑定 Agent 概要；知识库工具按作者绑定表） */
  async listTools(authorId: string): Promise<ListToolsResponse> {
    const tools = await this.dataSource.getRepository(AiToolEntity)
      .createQueryBuilder('tool')
      .orderBy('tool.tool_id', 'ASC')
      .getMany();
    const bindings = await this.resolveToolBindings(authorId, tools);
    const items = tools.map((tool) => {
      const binding = bindings.get(tool.tool_id)!;
      return toToolListItem(tool, binding.agent, binding.agentId);
    });
    return { tools: items };
  }

  /**
   * 更新工具（绑定 Agent / 启停 / 改名）。
   * - 写作工具：绑定写 ai_tools.agent_id（历史口径不变）
   * - 知识库工具（§5.7.6 步 3）：按作者写 knowledge_tool_bindings；agent_id=null 表示显式解绑
   * - D29：角色身份 Agent（role_agent / character_id 非空）不可绑定知识库工具 → 409 AGENT_NOT_BINDABLE
   */
  async updateTool(authorId: string, toolId: string, input: UpdateToolInput): Promise<{ tool: AiToolListItem; warning: string | null }> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(AiToolEntity);
      const tool = await repo.findOneBy({ tool_id: toolId });
      if (!tool) throw new NotFoundException('AI tool not found');

      const knowledge = isKnowledgeToolId(tool.tool_id);
      if (input.name !== undefined) tool.name = input.name;
      if (input.description !== undefined) tool.description = input.description;
      if (input.enabled !== undefined) tool.enabled = input.enabled;
      if (input.agent_id !== undefined) {
        if (input.agent_id !== null) {
          const agent = await manager.getRepository(AgentEntity).findOneBy({ id: input.agent_id, author_id: authorId });
          if (!agent) throw new NotFoundException('Agent not found');
          if (knowledge && !isKnowledgeBindableAgent(agent)) {
            throw new ConflictException({
              message: '角色 Agent 不能绑定知识库工具',
              details: { subcode: 'AGENT_NOT_BINDABLE', tool_id: tool.tool_id, agent_id: agent.id }
            });
          }
        }
        if (knowledge) {
          // ai_tools.agent_id 是跨作者共享的全局值，知识库绑定落作者级绑定表，legacy 字段保持不动
          await this.writeKnowledgeBinding(manager, authorId, tool.tool_id, input.agent_id);
        } else {
          tool.agent_id = input.agent_id;
        }
      }
      await manager.save(tool);

      const binding = await this.readEffectiveBinding(manager, authorId, tool);
      const warning = input.enabled === false && binding.agentId
        ? '工具已停用，进行中的 AI 任务不受影响，新任务将被拒绝'
        : null;
      await this.auditService.record(authorId, 'ai_tool_update', 'ai_tool', tool.id, {
        tool_id: tool.tool_id,
        fields: Object.keys(input)
      });
      return { tool: toToolListItem(tool, binding.agent, binding.agentId), warning };
    });
  }

  /** 供 M3a 发起任务解析：校验工具存在且启用，返回工具（含绑定 Agent 判定） */
  async resolveToolForTask(toolId: string): Promise<{ tool: AiToolEntity; agentId: string | null }> {
    const tool = await this.dataSource.getRepository(AiToolEntity).findOneBy({ tool_id: toolId });
    if (!tool) throw new NotFoundException({ message: 'AI tool not found', details: { tool_id: toolId } });
    if (!tool.enabled) {
      throw new ConflictException({ message: 'AI tool is disabled', details: { tool_id: toolId } });
    }
    return { tool, agentId: tool.agent_id };
  }

  /**
   * 按作者解析工具的有效绑定（§5.7.6 步 3）。
   * 写作工具沿用 ai_tools.agent_id；知识库工具以作者绑定行为准（存在即生效，null 表示显式解绑），
   * 无绑定行时才回落到 ai_tools.agent_id 的 legacy 全局值；知识库绑定 Agent 必须归属该作者。
   */
  private async resolveToolBindings(
    authorId: string,
    tools: AiToolEntity[]
  ): Promise<Map<string, { agentId: string | null; agent: AgentEntity | null }>> {
    const knowledgeToolIds = tools
      .filter((tool) => isKnowledgeToolId(tool.tool_id))
      .map((tool) => tool.tool_id);
    const rows = knowledgeToolIds.length
      ? await this.dataSource.getRepository(KnowledgeToolBindingEntity).find({
          where: { author_id: authorId, tool_id: In(knowledgeToolIds) }
        })
      : [];
    const rowMap = new Map(rows.map((row) => [row.tool_id, row.agent_id]));

    const candidateOf = (tool: AiToolEntity): string | null =>
      isKnowledgeToolId(tool.tool_id) && rowMap.has(tool.tool_id)
        ? rowMap.get(tool.tool_id) ?? null
        : tool.agent_id;

    const candidateIds = new Set<string>();
    for (const tool of tools) {
      const candidate = candidateOf(tool);
      if (candidate) candidateIds.add(candidate);
    }
    const agents = candidateIds.size
      ? await this.dataSource.getRepository(AgentEntity).find({ where: { id: In([...candidateIds]) } })
      : [];
    const agentMap = new Map(agents.map((agent) => [agent.id, agent]));

    const resolved = new Map<string, { agentId: string | null; agent: AgentEntity | null }>();
    for (const tool of tools) {
      const candidate = candidateOf(tool);
      const agent = candidate ? agentMap.get(candidate) ?? null : null;
      // 知识库工具只认本作者 Agent（legacy 全局值可能属于别的作者）
      const usable = isKnowledgeToolId(tool.tool_id)
        ? agent && agent.author_id === authorId ? agent : null
        : agent;
      resolved.set(tool.tool_id, { agentId: usable?.id ?? null, agent: usable });
    }
    return resolved;
  }

  /** 事务内读取单个工具的有效绑定（写入后回包用） */
  private async readEffectiveBinding(
    manager: EntityManager,
    authorId: string,
    tool: AiToolEntity
  ): Promise<{ agentId: string | null; agent: AgentEntity | null }> {
    const knowledge = isKnowledgeToolId(tool.tool_id);
    let candidate = tool.agent_id;
    if (knowledge) {
      const row = await manager.getRepository(KnowledgeToolBindingEntity)
        .findOneBy({ author_id: authorId, tool_id: tool.tool_id });
      if (row) candidate = row.agent_id;
    }
    if (!candidate) return { agentId: null, agent: null };
    const agent = await manager.getRepository(AgentEntity).findOneBy({ id: candidate });
    const usable = knowledge ? (agent && agent.author_id === authorId ? agent : null) : agent;
    return { agentId: usable?.id ?? null, agent: usable };
  }

  /** 知识库工具按 (author_id, tool_id) 落作者级绑定；agent_id=null 为显式解绑 */
  private async writeKnowledgeBinding(
    manager: EntityManager,
    authorId: string,
    toolId: string,
    agentId: string | null
  ): Promise<void> {
    const repo = manager.getRepository(KnowledgeToolBindingEntity);
    const existing = await repo.findOneBy({ author_id: authorId, tool_id: toolId });
    if (existing) {
      existing.agent_id = agentId;
      await repo.save(existing);
      return;
    }
    const row = repo.create();
    row.author_id = authorId;
    row.tool_id = toolId;
    row.agent_id = agentId;
    await repo.save(row);
  }

  private async clearOtherDefaults(manager: EntityManager, authorId: string): Promise<void> {
    await manager.getRepository(AgentEntity)
      .createQueryBuilder()
      .update()
      .set({ is_default: false })
      .where('author_id = :authorId', { authorId })
      .andWhere('is_default = true')
      .execute();
  }

  // ═══════════════════════════════════════════════════════════════════
  // V2 方法：作品级 Agent 管理（版本快照 / 分组 / 流程进度）
  // 所有 V2 方法开头先校验 authorId 归属
  // ═══════════════════════════════════════════════════════════════════

  /**
   * V2 创建 Agent（作品级）：kind 互斥校验 + 版本快照 version_no=1。
   */
  async createAgentV2(authorId: string, input: CreateAgentV2Input): Promise<AgentEntity> {
    try {
      validateAgentIdentity({
        kind: input.kind ?? 'legacy',
        role_id: input.role_id ?? null,
        tool_name: input.tool_name ?? null,
        step_order: input.step_order ?? null
      });
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }

    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(AgentEntity);
      const agent = repo.create();
      agent.id = randomUUID();
      agent.author_id = authorId;
      agent.project_id = input.project_id ?? null;
      agent.kind = input.kind ?? 'legacy';
      agent.name = input.name;
      agent.description = input.description ?? '';
      agent.platform = input.platform ?? 'mock';
      agent.platform_config = input.platform_config ?? {};
      agent.model_id = input.model_id ?? 'default';
      agent.model_config = normalizeModelConfig(input.model_config ?? {});
      agent.role_id = input.role_id ?? null;
      // RA-0 §3.6/§7.2：新建时同步解析 character_id（direct → legacy → merged），未匹配保留 null 进未匹配清单
      agent.character_id = input.role_id
        ? await resolveCharacterId(manager, input.role_id, input.project_id ?? null)
        : null;
      if (input.role_id && !agent.character_id) {
        logger.warn(`RA-0: role_id ${input.role_id} 未匹配 characters（project ${input.project_id ?? 'null'}），Agent 仅写 role_id`);
      }
      agent.tool_name = input.tool_name ?? null;
      agent.step_order = input.step_order ?? null;
      agent.scope = input.scope ?? 'project';
      agent.source = input.source ?? 'manual';
      agent.tags = input.tags ?? [];
      agent.status = 'active';
      agent.is_default = input.is_default ?? false;
      agent.version_no = 1;
      agent.archived_at = null;

      if (agent.is_default && agent.project_id) {
        await this.clearOtherDefaultsV2(manager, authorId, agent.project_id, agent.kind);
      }

      await manager.save(agent);
      // 初始版本快照（独立表，事务内）
      await this.versionService.appendVersion(
        agent.id, 1, 'create', '创建 Agent', this.versionService.buildSnapshot(agent), manager
      );
      await this.auditService.record(authorId, 'agent_create_v2', 'ai_agent', agent.id, {
        kind: agent.kind,
        project_id: agent.project_id,
        name: agent.name
      });

      return agent;
    });
  }

  /**
   * V2 列出 Agent：支持多维度过滤 + 分页。
   */
  async listAgentsV2(
    authorId: string,
    query: ListAgentsV2Query
  ): Promise<{ items: AgentEntity[]; total: number; page: number; page_size: number }> {
    const page = query.page ?? 1;
    const pageSize = query.page_size ?? 20;

    const qb = this.dataSource.getRepository(AgentEntity)
      .createQueryBuilder('agent')
      .where('agent.author_id = :authorId', { authorId });

    if (query.project_id) {
      qb.andWhere('agent.project_id = :projectId', { projectId: query.project_id });
    }
    if (query.kind) {
      qb.andWhere('agent.kind = :kind', { kind: query.kind });
    }
    if (query.status) {
      qb.andWhere('agent.status = :status', { status: query.status });
    }
    if (query.role_id) {
      qb.andWhere('agent.role_id = :roleId', { roleId: query.role_id });
    }
    if (query.tool_name) {
      qb.andWhere('agent.tool_name = :toolName', { toolName: query.tool_name });
    }
    if (query.keyword) {
      qb.andWhere('agent.name ILIKE :keyword', { keyword: `%${query.keyword}%` });
    }

    const [items, total] = await qb
      .orderBy('agent.created_at', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();

    return { items, total, page, page_size: pageSize };
  }

  /**
   * V2 获取 Agent 详情。includeVersions=false 时从返回中剥 versions 字段。
   */
  async getAgentV2(
    authorId: string,
    agentId: string,
    includeVersions = true
  ): Promise<AgentEntity> {
    const agent = await this.dataSource.getRepository(AgentEntity)
      .findOneBy({ id: agentId, author_id: authorId });
    if (!agent) throw new NotFoundException('Agent not found');

    // versions 已迁移至独立表（agent_version），getAgentV2 不再剥离
    void includeVersions;
    return agent;
  }

  /**
   * V2 更新 Agent（白名单字段 + 版本快照 + 审计）。
   */
  async updateAgentV2(
    authorId: string,
    agentId: string,
    input: UpdateAgentV2Input
  ): Promise<AgentEntity> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(AgentEntity);
      const agent = await repo.findOneBy({ id: agentId, author_id: authorId });
      if (!agent) throw new NotFoundException('Agent not found');

      // 白名单：只更新 input 中存在的字段
      if (input.name !== undefined) agent.name = input.name;
      if (input.description !== undefined) agent.description = input.description;
      if (input.platform !== undefined) agent.platform = input.platform;
      if (input.platform_config !== undefined) agent.platform_config = input.platform_config;
      if (input.model_id !== undefined) agent.model_id = input.model_id;
      if (input.model_config !== undefined) agent.model_config = normalizeModelConfig(input.model_config);
      if (input.status !== undefined) {
        const status = input.status as AgentStatusV2;
        // 不允许禁用默认 Agent
        if (status === 'disabled' && agent.is_default) {
          throw new ConflictException('Cannot disable the default agent');
        }
        agent.status = status;
        if (status === 'archived') {
          agent.archived_at = new Date();
        } else {
          // 非 archived 状态清除归档时间
          agent.archived_at = null;
        }
      }
      if (input.is_default !== undefined) {
        if (input.is_default && agent.project_id) {
          await this.clearOtherDefaultsV2(manager, authorId, agent.project_id, agent.kind);
        }
        agent.is_default = input.is_default;
      }
      if (input.tags !== undefined) agent.tags = input.tags;
      if (input.manual_group_key !== undefined) {
        agent.manual_group_key = input.manual_group_key;
      }

      // 版本快照：自增 version_no + save + 插独立表行（事务内）
      agent.version_no += 1;
      await manager.save(agent);
      await this.versionService.appendVersion(
        agent.id, agent.version_no, 'update',
        `更新字段: ${Object.keys(input).join(',')}`,
        this.versionService.buildSnapshot(agent), manager
      );
      await this.auditService.record(authorId, 'agent_update_v2', 'ai_agent', agent.id, {
        fields: Object.keys(input)
      });

      return agent;
    });
  }

  /**
   * 归档 Agent：status=archived + archived_at=now + 版本快照 + 审计。
   * 仅对非已归档 Agent 生效。
   */
  async archiveAgent(authorId: string, agentId: string): Promise<AgentEntity> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(AgentEntity);
      const agent = await repo.findOneBy({ id: agentId, author_id: authorId });
      if (!agent) throw new NotFoundException('Agent not found');
      if (agent.status === 'archived') {
        throw new ConflictException('Agent is already archived');
      }

      agent.status = 'archived';
      agent.archived_at = new Date();
      agent.version_no += 1;
      await manager.save(agent);
      await this.versionService.appendVersion(
        agent.id, agent.version_no, 'archive', '归档 Agent', this.versionService.buildSnapshot(agent), manager
      );
      await this.auditService.record(authorId, 'agent_archive', 'ai_agent', agent.id, {
        name: agent.name
      });

      return agent;
    });
  }

  /**
   * 恢复 Agent：status=active + archived_at=null + 版本快照 + 审计。
   * 仅对已归档 Agent 生效。
   */
  async restoreAgent(authorId: string, agentId: string): Promise<AgentEntity> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(AgentEntity);
      const agent = await repo.findOneBy({ id: agentId, author_id: authorId });
      if (!agent) throw new NotFoundException('Agent not found');
      if (agent.status !== 'archived') {
        throw new ConflictException('Agent is not archived');
      }

      agent.status = 'active';
      agent.archived_at = null;
      agent.version_no += 1;
      await manager.save(agent);
      await this.versionService.appendVersion(
        agent.id, agent.version_no, 'restore', '恢复 Agent', this.versionService.buildSnapshot(agent), manager
      );
      await this.auditService.record(authorId, 'agent_restore', 'ai_agent', agent.id, {
        name: agent.name
      });

      return agent;
    });
  }

  /**
   * 强制删除 Agent（硬删）。
   * 规则：未归档且 !force → 抛 409；已归档 → 硬删；同时解除 role_agent_bindings。
   */
  async forceDeleteAgent(authorId: string, agentId: string, force = false): Promise<{ ok: boolean }> {
    return this.dataSource.transaction(async (manager) => {
      const agentRepo = manager.getRepository(AgentEntity);
      const bindingRepo = manager.getRepository('role_agent_bindings' as any);

      const agent = await agentRepo.findOneBy({ id: agentId, author_id: authorId });
      if (!agent) throw new NotFoundException('Agent not found');

      if (agent.status !== 'archived' && !force) {
        throw new ConflictException({
          message: 'Agent is not archived. Set force=true to hard-delete an active/disabled agent.',
          current_status: agent.status
        });
      }

      // 解除 role_agent_bindings
      await bindingRepo
        .createQueryBuilder()
        .delete()
        .where('agent_id = :agentId', { agentId })
        .execute();

      // 解除 ai_tools 绑定
      await manager.getRepository(AiToolEntity)
        .createQueryBuilder()
        .update()
        .set({ agent_id: null })
        .where('agent_id = :agentId', { agentId })
        .execute();

      // 硬删
      await agentRepo.remove(agent);

      await this.auditService.record(authorId, 'agent_force_delete', 'ai_agent', agent.id, {
        name: agent.name,
        was_archived: agent.status === 'archived'
      });

      return { ok: true };
    });
  }

  /**
   * 获取 Agent 的版本历史摘要（不含 snapshot 内容）。
   */
  async listVersions(authorId: string, agentId: string): Promise<AgentVersionSummary[]> {
    const agent = await this.dataSource.getRepository(AgentEntity)
      .findOneBy({ id: agentId, author_id: authorId });
    if (!agent) throw new NotFoundException('Agent not found');

    return this.versionService.listVersions(agentId);
  }

  /**
   * 回滚 Agent 到指定版本（事务 + 版本服务 + 审计）。
   */
  async rollbackVersion(authorId: string, agentId: string, versionNo: number): Promise<AgentEntity> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(AgentEntity);
      const agent = await repo.findOneBy({ id: agentId, author_id: authorId });
      if (!agent) throw new NotFoundException('Agent not found');

      // 读取目标版本快照（独立表，复用外层事务保证一致性）
      const snap = await this.versionService.getSnapshot(agentId, versionNo, manager);
      if (!snap) {
        throw new NotFoundException(`版本 ${versionNo} 不存在`);
      }

      // 用快照字段覆盖当前 agent（反向映射 Date 类型）
      for (const [key, val] of Object.entries(snap)) {
        if (key === 'created_at' || key === 'archived_at') {
          (agent as unknown as Record<string, unknown>)[key] = val != null ? new Date(val as string) : null;
        } else {
          (agent as unknown as Record<string, unknown>)[key] = val;
        }
      }

      // 回滚产生新版本（不覆盖当前），保留最近 MAX_VERSIONS
      agent.version_no += 1;
      await manager.save(agent);
      await this.versionService.appendVersion(
        agent.id, agent.version_no, 'rollback', `回滚至 v${versionNo}`,
        this.versionService.buildSnapshot(agent), manager
      );

      await this.auditService.record(authorId, 'agent_rollback', 'ai_agent', agent.id, {
        target_version: versionNo,
        new_version: agent.version_no
      });

      return agent;
    });
  }

  // ───────────────────────────── V2 内部辅助 ─────────────────────────────

  /** V2 的默认互斥清理：按 (project_id, kind) 维度清掉其他默认 */
  private async clearOtherDefaultsV2(
    manager: EntityManager,
    authorId: string,
    projectId: string,
    kind: string
  ): Promise<void> {
    await manager.getRepository(AgentEntity)
      .createQueryBuilder()
      .update()
      .set({ is_default: false })
      .where('author_id = :authorId', { authorId })
      .andWhere('project_id = :projectId', { projectId })
      .andWhere('kind = :kind', { kind })
      .andWhere('is_default = true')
      .execute();
  }
}
