// 模型配置中心 P3 · 执行层模型解析适配器
// 职责：把已就绪的 ModelResolutionService 接入实际执行路径，受灰度开关 MODEL_CONFIG_CENTER 门控。
// 硬要求（技术方案 §7）：开关关闭时零行为变化；解析失败（未配置/异常/cURL 条目）fail-open
// 回落既有 env 模型并记日志，不阻断任何既有执行链路。
import { Injectable, Logger } from '@nestjs/common';
import { env } from '../config/env';
import { ModelResolutionService } from './model-resolution.service';
import type { EffectiveModelResponse } from '@storyforge/contracts';

/** 执行层解析入口类型（映射到 ModelResolutionService 的公开方法） */
export type ModelExecutionScope =
  | 'chapter'
  | 'plot'
  | 'character'
  | 'character_map'
  | 'editor'
  | 'role_profile'
  | 'chat_room'
  | 'agent'
  | 'workflow'
  | 'knowledge_agent';

/** 解析输入（authorId 必填；workId/agentId/workflowId 按入口语义携带） */
export interface ModelExecutionInput {
  authorId: string;
  scope: ModelExecutionScope;
  workId?: string;
  agentId?: string;
  workflowId?: string;
}

/** 解析结果：模型名（覆盖 client 的 input.model）+ 完整解析快照（供 input_summary 落账） */
export interface ModelExecutionResult {
  model: string;
  resolution: EffectiveModelResponse;
}

/**
 * 执行层模型解析适配器（门控 + fail-open）。
 *
 * 约定：
 * - `isEnabled()` 为开关判断；关闭时所有 resolveForExecution 立即返回 null，零行为变化。
 * - 解析失败（MODEL_NOT_CONFIGURED / 归属异常 / 其他异常）一律返回 null 并记 warn 日志，
 *   调用方回落既有 env 静态模型，不因模型中心未配置而阻断任务。
 * - cURL 条目（connection_type === 'curl_openai_chat'）P3 不做运行时适配，返回 null 并记日志。
 * - 成功时返回 model 名（目录条目 model_id）与完整快照，调用方透传给 Provider / 写入 input_summary。
 */
@Injectable()
export class ModelExecutionResolver {
  private readonly logger = new Logger(ModelExecutionResolver.name);

  constructor(private readonly resolution: ModelResolutionService) {}

  /** 灰度开关：关闭时执行层完全不触发解析服务（零行为变化） */
  isEnabled(): boolean {
    return env.MODEL_CONFIG_CENTER;
  }

  /**
   * 解析执行层模型（fail-open）。
   * 返回 null 表示「未启用 / 解析失败 / cURL 条目不支持」，调用方继续用既有 env 模型。
   */
  async resolveForExecution(input: ModelExecutionInput): Promise<ModelExecutionResult | null> {
    if (!this.isEnabled()) return null;

    let resolution: EffectiveModelResponse;
    try {
      resolution = await this.callResolution(input);
    } catch (error) {
      // fail-open：任何解析失败都不阻断既有链路，只记日志
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `[model-execution] 解析模型失败（fail-open，回落既有 env 模型）：scope=${input.scope} ` +
          `work=${input.workId ?? '-'} ${message}`
      );
      return null;
    }

    // P3 不做 cURL 运行时适配：cURL 条目视为未解析，回落既有 env 模型并记录
    if (resolution.connection_type === 'curl_openai_chat') {
      this.logger.warn(
        `[model-execution] cURL 模型条目暂不支持执行层运行时（fail-open）：scope=${input.scope} ` +
          `model_catalog=${resolution.model_catalog_id ?? '-'}`
      );
      return null;
    }

    return { model: resolution.model_id, resolution };
  }

  private async callResolution(input: ModelExecutionInput): Promise<EffectiveModelResponse> {
    switch (input.scope) {
      case 'chapter':
        return this.resolution.resolveBuiltIn(input.authorId, this.requireWork(input), 'chapter');
      case 'plot':
        return this.resolution.resolveBuiltIn(input.authorId, this.requireWork(input), 'plot');
      case 'character':
        return this.resolution.resolveBuiltIn(input.authorId, this.requireWork(input), 'character');
      case 'character_map':
        return this.resolution.resolveBuiltIn(input.authorId, this.requireWork(input), 'character_map');
      case 'editor':
        return this.resolution.resolveBuiltIn(input.authorId, this.requireWork(input), 'editor');
      case 'role_profile':
        return this.resolution.resolveBuiltIn(input.authorId, this.requireWork(input), 'role_profile');
      case 'chat_room':
        return this.resolution.resolveBuiltIn(input.authorId, this.requireWork(input), 'chat_room');
      case 'agent':
        return this.resolution.resolveAgent(input.authorId, this.requireTarget(input, 'agentId'), input.workId);
      case 'workflow':
        return this.resolution.resolveWorkflow(input.authorId, this.requireTarget(input, 'workflowId'), input.workId);
      case 'knowledge_agent':
        return this.resolution.resolveKnowledgeAgent(input.authorId);
    }
  }

  private requireWork(input: ModelExecutionInput): string {
    if (!input.workId) {
      throw new Error(`scope=${input.scope} 缺少 workId`);
    }
    return input.workId;
  }

  private requireTarget(input: ModelExecutionInput, key: 'agentId' | 'workflowId'): string {
    const value = input[key];
    if (!value) {
      throw new Error(`scope=${input.scope} 缺少 ${key}`);
    }
    return value;
  }
}
