import { Inject, Injectable } from '@nestjs/common';
import {
  AGENT_TASK_ERROR_CODES,
  agentCharacterMapDraftSchema,
  agentKnowledgeJobDraftSchema,
  agentRoleProfileDraftSchema,
  agentWorkflowRunDraftSchema,
  getSpecializedDraftSchema,
  isAgentTaskSpecializedScope,
  type AgentTaskScope
} from '@storyforge/contracts';
import type { AgentTaskSessionEntity } from '../database/agent-task-session.entity';
import {
  AgentTaskCandidateInvalidError,
  AGENT_TASK_SPECIALIZED_EXECUTORS,
  type AgentTaskSpecializedExecutorPort
} from './agent-task-candidate.types';

/** 既有专用任务执行器的适配器集合（由 AgentTaskModule 通过 ModuleRef 懒解析） */
export interface AgentTaskSpecializedExecutorHandlers {
  createRoleProfileTask(
    authorId: string,
    workId: string,
    input: { character_id: string; fields: string[]; instruction: string; idempotencyKey: string }
  ): Promise<{ task: { id: string } }>;
  runWorkflow(
    authorId: string,
    workflowId: string,
    options: { parameters?: Record<string, unknown>; idempotencyKey?: string }
  ): Promise<{ aiTaskId: string; created?: boolean }>;
  generateCharacterMap(authorId: string, workId: string): Promise<{ aiTaskId: string }>;
  createKnowledgeJob(input: {
    ownerId: string;
    scope: 'global' | 'work';
    workId?: string | null;
    entryId?: string | null;
    agentId?: string | null;
    kind: string;
    input: Record<string, unknown>;
    idempotencyKey?: string;
    createdBy?: string;
  }): Promise<{ id: string }>;
}

/** 从助手消息正文提取草案 JSON（支持纯 JSON、```json 代码块、正文包裹对象） */
export function extractDraftJson(content: string): unknown {
  const raw = (content ?? '').trim();
  if (!raw) throw new AgentTaskCandidateInvalidError('草案内容为空');
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    // 继续尝试代码块与包裹对象
  }
  const fenced = /```(?:json)?\s*\n([\s\S]*?)\n?```/i.exec(raw);
  if (fenced) {
    try {
      return JSON.parse(fenced[1]!.trim()) as unknown;
    } catch {
      throw new AgentTaskCandidateInvalidError('草案 JSON 解析失败');
    }
  }
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      return JSON.parse(raw.slice(start, end + 1)) as unknown;
    } catch {
      throw new AgentTaskCandidateInvalidError('草案 JSON 解析失败');
    }
  }
  throw new AgentTaskCandidateInvalidError('草案不是合法 JSON 对象');
}

/** 按 scope 校验专用任务草案；失败统一抛 AgentTaskCandidateInvalidError */
export function validateSpecializedDraft(scope: AgentTaskScope, content: string): Record<string, unknown> {
  const schema = getSpecializedDraftSchema(scope);
  if (!schema || !isAgentTaskSpecializedScope(scope)) {
    throw new AgentTaskCandidateInvalidError(`不支持的专用任务类型：${scope}`);
  }
  const parsedJson = extractDraftJson(content);
  const parsed = schema.safeParse(parsedJson);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const path = first?.path?.length ? `${first.path.join('.')}: ` : '';
    throw new AgentTaskCandidateInvalidError(`草案字段不合法：${path}${first?.message ?? '格式不符'}`);
  }
  return (parsed.data ?? {}) as Record<string, unknown>;
}

/**
 * 专用任务执行器桥接（P2-2 / P2-3）。
 * - 平台通道确认：按 scope 校验草案并调用既有执行器，返回执行器引用（写入 submission_ref）；
 * - 模型通道（含自动回退）由候选服务在调用前拦截，不进入本桥接（不调用原执行器）；
 * - 草案校验失败抛 AgentTaskCandidateInvalidError，不产生执行器副作用。
 */
@Injectable()
export class AgentTaskSpecializedBridge implements AgentTaskSpecializedExecutorPort {
  constructor(
    @Inject(AGENT_TASK_SPECIALIZED_EXECUTORS)
    private readonly handlers: AgentTaskSpecializedExecutorHandlers
  ) {}

  async execute(input: {
    authorId: string;
    session: AgentTaskSessionEntity;
    candidateId: string;
    scope: AgentTaskScope;
    draft: Record<string, unknown>;
  }): Promise<Record<string, unknown>> {
    const idempotencyKey = `agent-task-candidate:${input.candidateId}`;
    switch (input.scope) {
      case 'role_profile': {
        const parsed = agentRoleProfileDraftSchema.safeParse(input.draft);
        if (!parsed.success) throw new AgentTaskCandidateInvalidError('角色资料草案校验失败');
        const workId = input.session.work_id;
        if (!workId) throw new AgentTaskCandidateInvalidError('角色资料任务缺少作品归属');
        const { task } = await this.handlers.createRoleProfileTask(input.authorId, workId, {
          character_id: parsed.data.character_id,
          fields: [...parsed.data.fields],
          instruction: parsed.data.instruction,
          idempotencyKey
        });
        return { executor: 'role_profile', ai_task_id: task.id };
      }
      case 'workflow_run': {
        const parsed = agentWorkflowRunDraftSchema.safeParse(input.draft);
        if (!parsed.success) throw new AgentTaskCandidateInvalidError('工作流运行草案校验失败');
        const result = await this.handlers.runWorkflow(input.authorId, parsed.data.workflow_id, {
          parameters: parsed.data.parameters,
          idempotencyKey: parsed.data.idempotency_key ?? idempotencyKey
        });
        return { executor: 'workflow_run', ai_task_id: result.aiTaskId };
      }
      case 'character_map': {
        const parsed = agentCharacterMapDraftSchema.safeParse(input.draft);
        if (!parsed.success) throw new AgentTaskCandidateInvalidError('角色建图草案校验失败');
        const workId = parsed.data.work_id ?? input.session.work_id;
        if (!workId) throw new AgentTaskCandidateInvalidError('角色建图任务缺少作品归属');
        const result = await this.handlers.generateCharacterMap(input.authorId, workId);
        return {
          executor: 'character_map',
          ai_task_id: result.aiTaskId,
          work_id: workId,
          ...(parsed.data.character_ids ? { character_ids: parsed.data.character_ids } : {}),
          ...(parsed.data.instruction ? { instruction: parsed.data.instruction } : {})
        };
      }
      case 'knowledge_job': {
        const parsed = agentKnowledgeJobDraftSchema.safeParse(input.draft);
        if (!parsed.success) throw new AgentTaskCandidateInvalidError('知识库 Job 草案校验失败');
        const workId = parsed.data.work_id ?? input.session.work_id ?? null;
        if (parsed.data.library_scope === 'work' && !workId) {
          throw new AgentTaskCandidateInvalidError('作品级知识库 Job 缺少作品归属');
        }
        const job = await this.handlers.createKnowledgeJob({
          ownerId: input.authorId,
          scope: parsed.data.library_scope,
          workId,
          entryId: parsed.data.entry_id ?? null,
          agentId: input.session.agent_id,
          kind: parsed.data.job_kind,
          input: {
            ...(parsed.data.entry_ids ? { entry_ids: parsed.data.entry_ids } : {}),
            ...(parsed.data.instruction ? { instruction: parsed.data.instruction } : {})
          },
          idempotencyKey: parsed.data.idempotency_key ?? idempotencyKey,
          createdBy: input.authorId
        });
        return { executor: 'knowledge_job', job_id: job.id };
      }
      default:
        throw new AgentTaskCandidateInvalidError(
          `不支持的专用任务类型：${input.scope}（${AGENT_TASK_ERROR_CODES.CANDIDATE_INVALID}）`
        );
    }
  }
}
