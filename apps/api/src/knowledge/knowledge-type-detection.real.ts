// M3c-3 知识库 R06 类型判定 LLM 实现（Few-shot）· real 实现
// 依据：docs/04-功能交付档案/M3c-3-知识库/06-设计更新-11类扩展与判定重构.md §5.2
// 行为：注入 LLM chat 能力，system 取 TYPE_DETECTION_SYSTEM_PROMPT（11 类 few-shot 真源），
//       user 取 buildTypeDetectionUserPrompt；解析 LLM JSON 输出并校验：
//       type ∈ 11 值、confidence ∈ [0,1]、reason 非空。非法 JSON / 缺凭据 / 调用失败
//       返回可辨识空结果（type:null, confidence:0, reason:''），不抛错。
// 约束：提示词文本一律导入自 docs/02-技术与架构/knowledge-prompts/typeDetection.ts，不得复制。
import { knowledgeEntryTypeSchema } from '@storyforge/contracts';
import {
  TYPE_DETECTION_SYSTEM_PROMPT,
  buildTypeDetectionUserPrompt
} from '../../../../docs/02-技术与架构/knowledge-prompts/typeDetection';
import type { KnowledgeTypeDetectionPort, TypeDetectionInput, TypeDetectionResult } from './knowledge-type-detection.port';

/** LLM 底层依赖：复用 Coze / OpenAI 客户端的 chat({system, user}) 约定（M3b 已具备）。
 * chat 可选：无凭据时装配层不提供 chat，detectType 直接返回空结果（走规则兜底）。
 * P3 收敛子项：chat 入参支持可选 model（逐请求模型覆盖），底层按需透传到 OpenAI client。 */
export interface TypeDetectionLlmDeps {
  chat?: (input: { system: string; user: string; model?: string }) => Promise<string>;
  logger?: { warn: (message: string) => void };
}

/** 解析 LLM 返回的 JSON 对象（容错：剥代码围栏、取首个 {..}，失败返回 null） */
function parseJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const withoutFence = trimmed
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  try {
    return JSON.parse(withoutFence) as Record<string, unknown>;
  } catch {
    const start = withoutFence.indexOf('{');
    const end = withoutFence.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(withoutFence.slice(start, end + 1)) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    return null;
  }
}

/** 可辨识空结果：无判定（无凭据 / 非法 JSON / 校验失败），上层据此走规则兜底 */
const EMPTY_RESULT: TypeDetectionResult = { type: null, confidence: 0, reason: '' };

/**
 * 真实类型判定（Few-shot LLM）。
 * 有 LLM 凭据时构建 system/user 提示词调 chat；输出非法或校验失败返回空结果。
 */
export class RealKnowledgeTypeDetection implements KnowledgeTypeDetectionPort {
  constructor(private readonly deps: TypeDetectionLlmDeps) {}

  async detectType(input: TypeDetectionInput): Promise<TypeDetectionResult> {
    // P3b：cURL 条目逐请求 chat 覆盖，优先于单例依赖；仅覆盖当前调用
    const chat = input.chatOverride ?? this.deps.chat;
    if (!chat) return EMPTY_RESULT;

    const system = TYPE_DETECTION_SYSTEM_PROMPT;
    const user = buildTypeDetectionUserPrompt(input.title ?? '', input.rawContent);

    let answer: string;
    try {
      answer = await chat({ system, user, ...(input.model ? { model: input.model } : {}) });
    } catch (err) {
      this.deps.logger?.warn(
        `[knowledge-type-detection] LLM 调用失败，返回空结果：${err instanceof Error ? err.message : String(err)}`
      );
      return EMPTY_RESULT;
    }

    const parsed = parseJsonObject(answer);
    if (!parsed) return EMPTY_RESULT;

    const typeRaw = parsed.type;
    const confidenceRaw = parsed.confidence;
    const reasonRaw = parsed.reason;

    const typeParsed = knowledgeEntryTypeSchema.safeParse(typeRaw);
    if (!typeParsed.success) return EMPTY_RESULT;

    const confidence = typeof confidenceRaw === 'number' ? confidenceRaw : NaN;
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) return EMPTY_RESULT;

    const reason = typeof reasonRaw === 'string' ? reasonRaw.trim() : '';
    if (!reason) return EMPTY_RESULT;

    return { type: typeParsed.data, confidence, reason };
  }
}
