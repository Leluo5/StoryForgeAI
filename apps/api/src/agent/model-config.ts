import { modelConfigV2Schema, type ModelConfigV2 } from '@storyforge/contracts';

/** 默认模型参数（与契约 modelConfigV2Schema 的 default 值一致；model 为 optional 缺省不输出）。 */
export const DEFAULT_MODEL_CONFIG: ModelConfigV2 = {
  temperature: 0.7,
  top_p: 1.0,
  max_tokens: 2048,
  system_prompt: '',
  stream: false,
  frequency_penalty: 0,
  presence_penalty: 0,
  response_format: 'text',
  stop: []
};

/**
 * 归一化 model_config（M4-T6：完整 LLM 参数校验 + 默认补齐）。
 * 用契约 modelConfigV2Schema.parse 强校验并补默认值；缺省字段由 Zod default 补齐，
 * 旧记录（仅 {temperature, max_tokens}）可读。返回完整 ModelConfigV2。
 * @throws ZodError 当值越界/类型错误时。
 */
export function normalizeModelConfig(raw: unknown): ModelConfigV2 {
  const cfg = modelConfigV2Schema.parse(raw ?? {});
  return cfg;
}

/** 透传给真实 Provider 的 Agent 模型参数（06 域 T1.4 / D-3=A） */
export interface AgentModelParams {
  temperature?: number;
  maxTokens?: number;
  systemPrompt?: string;
}

/**
 * 从 Agent 原始 model_config 提取透传参数。
 * 与 normalizeModelConfig 的区别：**不补默认值**——只取库里显式存在的字段，
 * 未配置时返回空对象，Provider 因此回落既有默认行为（温度 0.7、不传 max_tokens、基础系统提示）。
 * 越界值（temperature 不在 0–2、max_tokens 不在 1–32768）按未配置处理，避免把脏配置传给上游。
 */
export function resolveAgentModelParams(raw: unknown): AgentModelParams {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const config = raw as Record<string, unknown>;
  const params: AgentModelParams = {};
  const temperature = config.temperature;
  if (typeof temperature === 'number' && Number.isFinite(temperature) && temperature >= 0 && temperature <= 2) {
    params.temperature = temperature;
  }
  const maxTokens = config.max_tokens;
  if (
    typeof maxTokens === 'number' &&
    Number.isInteger(maxTokens) &&
    maxTokens >= 1 &&
    maxTokens <= 32768
  ) {
    params.maxTokens = maxTokens;
  }
  const systemPrompt = config.system_prompt;
  if (typeof systemPrompt === 'string' && systemPrompt.trim() !== '') {
    params.systemPrompt = systemPrompt;
  }
  return params;
}
