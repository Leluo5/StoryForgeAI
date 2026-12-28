import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
  AgentTaskError,
  AgentTaskScope,
  CurlTemplate,
  EffectiveModelResponse
} from '@storyforge/contracts';
import { AGENT_TASK_ERROR_CODES, modelConfigSchema } from '@storyforge/contracts';
import { CurlOpenAiChatClient } from '../model/model-curl-client.runtime';
import { ModelConnectionService } from '../model/model-connection.service';
import { ModelResolutionService } from '../model/model-resolution.service';
import { env } from '../config/env';
import {
  OpenAiCompatibleChatClient,
  OpenAiChatError,
  resolveOpenAiChatCredentials,
  type ChatUsage,
  type OpenAiChatCredentials
} from '../ai/openai-chat.client';
import {
  composeModelSystemPrompt,
  renderModelUserPrompt,
  type AgentTaskHistoryMessage
} from './agent-task.prompt';
import { mapModelProviderError, mapModelResolutionError, sanitizeAgentTaskMessage } from './agent-task.errors';

/** 模型通道所需的 Agent 本地字段（来自 ai_agents，不含凭据） */
export interface ModelAgentProfile {
  id: string;
  author_id: string;
  model_config?: Record<string, unknown>;
}

export interface ModelTurnInput {
  authorId: string;
  agent: ModelAgentProfile;
  scope: AgentTaskScope;
  workId: string | null;
  chapterId: string | null;
  context: Record<string, unknown>;
  /** 当前轮之前的成功对话历史（不含本轮助手占位消息） */
  history: AgentTaskHistoryMessage[];
  /** 本轮用户消息 */
  currentMessage: string;
  resolution: EffectiveModelResponse;
}

export type ModelResolutionOutcome =
  | { ok: true; resolution: EffectiveModelResponse }
  | { ok: false; error: AgentTaskError };

export type ModelTurnOutcome =
  | {
      ok: true;
      content: string;
      modelCatalogId: string | null;
      modelId: string;
      latencyMs: number;
      usage?: ChatUsage;
    }
  | { ok: false; error: AgentTaskError };

/** 统一模型对话端口（OpenAI 兼容 Provider 与 cURL 运行时共用形状） */
interface ModelChatPort {
  chatWithUsage(input: {
    system: string;
    user: string;
    temperature?: number;
    maxTokens?: number;
    model?: string;
  }): Promise<{ content: string; usage?: ChatUsage }>;
}

/** Provider 凭据解析（默认从 env 读取；单测可注入替身，不触真实网络） */
export type ProviderCredentialsResolver = (modelId: string) => OpenAiChatCredentials | undefined;

export const AGENT_TASK_PROVIDER_CREDENTIALS = Symbol('AGENT_TASK_PROVIDER_CREDENTIALS');

function defaultProviderCredentials(modelId: string): OpenAiChatCredentials | undefined {
  return resolveOpenAiChatCredentials(env, modelId);
}

/**
 * 模型通道适配器（P1-4）。
 * - 调用模型配置中心完整解析链 `ModelResolutionService.resolveAgent`（Agent → 作品 → 全局 → 旧配置）；
 * - 无可用模型或停用无回退时返回 MODEL_NOT_CONFIGURED（回退场景由执行器映射为
 *   AGENT_MODEL_FALLBACK_UNAVAILABLE），不静默改用平台或 mock；
 * - 执行按连接类型分流：cURL 条目解密模板构造 CurlOpenAiChatClient，Provider 条目走
 *   OpenAI 兼容客户端；Agent 本地 model_config.system_prompt 优先，为空用任务模板与对话历史。
 */
@Injectable()
export class AgentModelChannel {
  constructor(
    @Inject(ModelResolutionService) private readonly resolution: ModelResolutionService,
    @Inject(ModelConnectionService) private readonly connectionService: ModelConnectionService,
    @Optional()
    @Inject(AGENT_TASK_PROVIDER_CREDENTIALS)
    private readonly providerCredentials?: ProviderCredentialsResolver
  ) {}

  /** 按模型配置中心完整解析链解析 Agent 可用模型 */
  async resolveModel(
    authorId: string,
    agentId: string,
    workId?: string | null
  ): Promise<ModelResolutionOutcome> {
    try {
      const resolved = await this.resolution.resolveAgent(
        authorId,
        agentId,
        workId ?? undefined
      );
      if (resolved.connection_type === 'curl_openai_chat' && !resolved.model_catalog_id) {
        return {
          ok: false,
          error: {
            code: AGENT_TASK_ERROR_CODES.MODEL_NOT_CONFIGURED,
            message: '模型连接缺少目录条目，无法执行 cURL 模型',
            channel: 'model'
          }
        };
      }
      return { ok: true, resolution: resolved };
    } catch (error) {
      return { ok: false, error: mapModelResolutionError(error) };
    }
  }

  /** 执行一轮模型通道生成 */
  async invokeTurn(input: ModelTurnInput): Promise<ModelTurnOutcome> {
    const config = this.parseAgentModelConfig(input.agent.model_config);
    const system = composeModelSystemPrompt(input.scope, config.system_prompt);
    const user = renderModelUserPrompt({
      scope: input.scope,
      workId: input.workId,
      chapterId: input.chapterId,
      context: input.context,
      history: input.history,
      currentMessage: input.currentMessage
    });

    const port = await this.createChatPort(input.authorId, input.resolution);
    if (!port.ok) return { ok: false, error: port.error };

    const startedAt = Date.now();
    try {
      const result = await port.chat.chatWithUsage({
        system,
        user,
        temperature: config.temperature,
        maxTokens: config.max_tokens,
        model: input.resolution.model_id
      });
      return {
        ok: true,
        content: result.content,
        modelCatalogId: input.resolution.model_catalog_id ?? null,
        modelId: input.resolution.model_id,
        latencyMs: Date.now() - startedAt,
        ...(result.usage ? { usage: result.usage } : {})
      };
    } catch (error) {
      return { ok: false, error: mapModelProviderError(error) };
    }
  }

  private parseAgentModelConfig(raw: Record<string, unknown> | undefined): {
    system_prompt: string;
    temperature: number;
    max_tokens: number;
  } {
    const parsed = modelConfigSchema.safeParse(raw ?? {});
    if (parsed.success) {
      return {
        system_prompt: parsed.data.system_prompt,
        temperature: parsed.data.temperature,
        max_tokens: parsed.data.max_tokens
      };
    }
    return { system_prompt: '', temperature: 0.7, max_tokens: 2048 };
  }

  /** 按连接类型构造对话端口：cURL 条目解密模板；Provider 条目用 OpenAI 兼容凭据 */
  private async createChatPort(
    authorId: string,
    resolution: EffectiveModelResponse
  ): Promise<{ ok: true; chat: ModelChatPort } | { ok: false; error: AgentTaskError }> {
    if (resolution.connection_type === 'curl_openai_chat') {
      const catalogId = resolution.model_catalog_id;
      if (!catalogId) {
        return {
          ok: false,
          error: {
            code: AGENT_TASK_ERROR_CODES.MODEL_NOT_CONFIGURED,
            message: '模型连接缺少目录条目，无法执行 cURL 模型',
            channel: 'model'
          }
        };
      }
      try {
        const conn = await this.connectionService.getConnectionTemplate(authorId, catalogId);
        const template = JSON.parse(conn.template) as CurlTemplate;
        if (
          template?.type !== 'curl_openai_chat' ||
          template.method !== 'POST' ||
          !template.url ||
          !template.body
        ) {
          return {
            ok: false,
            error: {
              code: AGENT_TASK_ERROR_CODES.MODEL_NOT_CONFIGURED,
              message: 'cURL 模型模板结构非法',
              channel: 'model'
            }
          };
        }
        return { ok: true, chat: new CurlOpenAiChatClient(template) };
      } catch (error) {
        // 绝不把模板/凭据写入错误摘要
        return {
          ok: false,
          error: {
            code: AGENT_TASK_ERROR_CODES.MODEL_NOT_CONFIGURED,
            message: sanitizeAgentTaskMessage(
              `cURL 模型连接不可用：${error instanceof Error ? error.message : '未知错误'}`
            ),
            channel: 'model'
          }
        };
      }
    }

    const credentials = (this.providerCredentials ?? defaultProviderCredentials)(resolution.model_id);
    if (!credentials) {
      return {
        ok: false,
        error: {
          code: AGENT_TASK_ERROR_CODES.MODEL_NOT_CONFIGURED,
          message: '模型 Provider 凭据未配置（AI_OPENAI_*）',
          channel: 'model'
        }
      };
    }
    try {
      return { ok: true, chat: new OpenAiCompatibleChatClient(credentials) };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof OpenAiChatError
          ? mapModelProviderError(error)
          : {
              code: AGENT_TASK_ERROR_CODES.MODEL_NOT_CONFIGURED,
              message: sanitizeAgentTaskMessage(
                error instanceof Error ? error.message : '模型客户端初始化失败'
              ),
              channel: 'model'
            }
      };
    }
  }
}
