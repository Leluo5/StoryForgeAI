// M3c-5 知识库增强 · T06 标签建议 provider 装配端口
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §5.3
//
// 装配口径与 buildTypeDetectionProvider 一致：复用 Coze→OpenAI 回退链，
// 无凭据时不提供 chat，provider 内部走规则兜底（LLM 层视为丢弃）。
import { KnowledgeCozeClient } from '../knowledge-coze.client';
import { KnowledgeOpenAiClient, KnowledgeModelError } from '../knowledge-openai.client';
import type { LlmAssemblyInput } from '../knowledge.module';
import { KnowledgeTagSuggestionProvider, type TagSuggestionLlmDeps } from './tag-suggestion.provider';

export const KNOWLEDGE_TAG_SUGGESTION_PROVIDER = Symbol('KNOWLEDGE_TAG_SUGGESTION_PROVIDER');

const knowledgeModelLogger = {
  warn: (message: string) => console.warn(message),
  log: (message: string) => console.log(message)
};

export type { TagSuggestionLlmDeps };

/**
 * 装配标签建议 provider：有凭据 → 接真实 LLM 通道（Coze→OpenAI 回退）；
 * 无凭据 → 无 chat（仅规则层，llm_dropped=true）。
 * 纯函数：仅依赖注入的装配输入，便于单测凭据组合（隔离全局 env）。
 */
export function buildTagSuggestionProvider(
  input: LlmAssemblyInput,
  logger: { warn: (message: string) => void; log: (message: string) => void } = knowledgeModelLogger
): KnowledgeTagSuggestionProvider {
  const { mode, coze: cozeCreds, openai: openaiCreds } = input;

  let coze: KnowledgeCozeClient | null = null;
  let openai: KnowledgeOpenAiClient | null = null;

  if (mode === 'coze') {
    if (cozeCreds) coze = new KnowledgeCozeClient(cozeCreds);
  } else if (mode === 'openai') {
    if (openaiCreds) openai = new KnowledgeOpenAiClient(openaiCreds);
  } else {
    if (cozeCreds) coze = new KnowledgeCozeClient(cozeCreds);
    if (openaiCreds) openai = new KnowledgeOpenAiClient(openaiCreds);
  }

  if (!coze && !openai) {
    logger.warn('[knowledge-tag-suggest] 无可用 LLM 凭据，标签建议仅规则层（llm_dropped=true）');
    return new KnowledgeTagSuggestionProvider({});
  }

  logger.log(
    `[knowledge-tag-suggest] LLM 层已装配（coze=${Boolean(coze)}, openai=${Boolean(openai)}, mode=${mode}）`
  );

  // 未配置底层时抛业务错误（与结构判定保持一致的错误码口径）
  const notConfigured = (): KnowledgeModelError =>
    new KnowledgeModelError('真实 LLM 底层不可用（Coze/OpenAI 均未配置）', 'NOT_CONFIGURED');

  return new KnowledgeTagSuggestionProvider({
    chat: async ({ system, user, model }) => {
      if (coze) {
        try {
          return await coze.chat({ system, user });
        } catch (err) {
          logger.warn(
            `[knowledge-tag-suggest] Coze 调用失败，回退 OpenAI：${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
      if (openai) return openai.chat({ system, user, ...(model ? { model } : {}) });
      throw notConfigured();
    },
    logger
  });
}