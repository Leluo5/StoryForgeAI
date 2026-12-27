// M3c-5 知识库增强 · T06 标签建议 provider
// 依据：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §5.3
//
// 职责（T06 交付范围）：
//   1. 规则层：matchTagsByDictionary（长词优先、基础置信度 0.85、按 type 叠加分类先验）。
//   2. LLM 层：复用知识 LLM chat({system,user}) 通道，超时 8 秒；
//      非 JSON / 字段缺失 → llm_dropped=true（仅规则生效）。
//   3. 合并：同名取最大置信度、已有标签剔除、建议 ≤8、新候选 ≤3。
//
// fail-open：LLM 与规则都失败时返回空建议 + llm_dropped=true，不抛错（调用方据此不写建议表）。
//
// 约束：提示词文本一律导入自 docs/02-技术与架构/knowledge-prompts/tagSuggestion.ts，不得复制。
import {
  TAG_SUGGESTION_SYSTEM_PROMPT,
  buildTagSuggestionUserPrompt
} from '../../../../../docs/02-技术与架构/knowledge-prompts/tagSuggestion';
import { matchTagsByDictionary, type RuleHit } from './tag-dictionary';
import {
  mergeTagSuggestions,
  parseTagSuggestionResult,
  type MergedTagSuggestion
} from './tag-suggestion-parse';

/** LLM 层超时（02 §5.3：8 秒） */
const LLM_TIMEOUT_MS = 8_000;

/** 正文片段送入 LLM 的截断上限（提示词约定 1500–3000 字） */
const CONTENT_EXCERPT_MAX = 2_000;

/** LLM 底层依赖：复用 Coze / OpenAI 客户端的 chat({system, user}) 约定。
 * chat 可选：无凭据时装配层不提供 chat，LLM 层直接跳过（走规则兜底）。
 * P3 收敛子项：chat 入参支持可选 model（逐请求模型覆盖），底层按需透传到 OpenAI client。 */
export interface TagSuggestionLlmDeps {
  chat?: (input: { system: string; user: string; model?: string }) => Promise<string>;
  logger?: { warn: (message: string) => void };
}

/** 单个条目的建议请求（调用方负责取文本与受控词表） */
export interface TagSuggestionRequest {
  /** 条目 entry_type，用于叠加分类先验 */
  type: string;
  title?: string;
  rawContent: string;
  /** 条目已有标签展示名（建议中剔除） */
  existingTagNames?: string[];
  /** 受控词表：系统预置 ∪ 作者标签（LLM 建议必须来自此列表，否则降为新候选） */
  allowedTagNames: string[];
  /** 可选：structured 摘要或关键字段 */
  structuredDigest?: string;
  /**
   * 模型配置中心 P3 收敛子项：逐请求模型覆盖（knowledge_agent scope 解析结果）。
   * 可选：未传（开关关闭 / 解析失败）沿用既有 env 静态模型，零行为变化。
   */
  model?: string;
  /**
   * 模型配置中心 P3b：cURL 条目逐请求 chat 覆盖（CurlOpenAiChatClient.chat.bind）。
   * 可选：优先于 provider 单例 chat，仅覆盖当前调用；未传沿用既有依赖，零行为变化。
   */
  chatOverride?: (input: { system: string; user: string; model?: string }) => Promise<string>;
}

/** 可辨识空结果：无 LLM 通道或 LLM 输出不可用时，LLM 层视为被丢弃 */
const EMPTY_MERGED: MergedTagSuggestion = {
  suggestions: [],
  new_tag_candidates: [],
  llm_dropped: true
};

/**
 * 标签建议 provider：规则层 + LLM 层 + 合并。
 * 无状态，可跨条目复用；所有异常在内部消化，永不向上抛出。
 */
export class KnowledgeTagSuggestionProvider {
  constructor(private readonly deps: TagSuggestionLlmDeps = {}) {}

  async suggest(request: TagSuggestionRequest): Promise<MergedTagSuggestion> {
    const ruleHits = this.ruleHits(request);
    // P3b：cURL 条目逐请求 chat 覆盖，优先于单例依赖；仅覆盖当前调用
    const activeChat = request.chatOverride ?? this.deps.chat;
    if (ruleHits.length === 0 && !activeChat) return EMPTY_MERGED;

    const llm = await this.suggestByLlm(request, activeChat);
    return mergeTagSuggestions(ruleHits, llm, {
      existingTagNames: request.existingTagNames ?? [],
      allowedTagNames: request.allowedTagNames
    });
  }

  // ───────────────────────────── 规则层 ─────────────────────────────

  /** 规则命中：扫描标题 + 正文，长词优先、基础置信度 0.85 + 分类先验 */
  private ruleHits(request: TagSuggestionRequest): RuleHit[] {
    const text = `${request.title?.trim() ?? ''}\n${request.rawContent}`;
    const exclude = new Set<string>(request.existingTagNames ?? []);
    return matchTagsByDictionary(text, { type: request.type, excludeNames: exclude });
  }

  // ───────────────────────────── LLM 层 ─────────────────────────────

  /** LLM 建议；无通道 / 超时 / 失败 / 输出不可解析 → null（调用方按 llm_dropped 处理） */
  private async suggestByLlm(
    request: TagSuggestionRequest,
    chat: ((input: { system: string; user: string; model?: string }) => Promise<string>) | undefined
  ): Promise<ReturnType<typeof parseTagSuggestionResult>> {
    if (!chat) return null;

    const user = buildTagSuggestionUserPrompt({
      type: request.type,
      ...(request.title ? { title: request.title } : {}),
      existingTagNames: request.existingTagNames ?? [],
      allowedTagNames: request.allowedTagNames,
      ...(request.structuredDigest ? { structuredDigest: request.structuredDigest } : {}),
      contentExcerpt: request.rawContent.slice(0, CONTENT_EXCERPT_MAX)
    });

    try {
      const raw = await this.chatWithTimeout(chat, TAG_SUGGESTION_SYSTEM_PROMPT, user, request.model);
      return parseTagSuggestionResult(raw);
    } catch (err) {
      this.deps.logger?.warn(
        `[knowledge-tag-suggest] LLM 调用失败，降级为仅规则层：${err instanceof Error ? err.message : String(err)}`
      );
      return null;
    }
  }

  /** 带 8 秒超时的 chat；超时抛错由调用方降级（fail-open） */
  private async chatWithTimeout(
    chat: (input: { system: string; user: string; model?: string }) => Promise<string>,
    system: string,
    user: string,
    model?: string
  ): Promise<string> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        chat({ system, user, ...(model ? { model } : {}) }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('KNOWLEDGE_TAG_SUGGEST_TIMEOUT')), LLM_TIMEOUT_MS);
        })
      ]);
    } finally {
      // 命中超时或正常返回都必须清定时器，避免挂起句柄
      if (timer) clearTimeout(timer);
    }
  }
}