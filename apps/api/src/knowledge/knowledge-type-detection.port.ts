// M3c-3 知识库 R06 类型判定 LLM 实现（Few-shot）· 端口接口
// 依据：docs/04-功能交付档案/M3c-3-知识库/06-设计更新-11类扩展与判定重构.md §5.1~§5.2
// 行为：定义类型判定端口（注入 LLM 实现），输出 {type, confidence, reason}；
//       type 为 null 表示「无判定」/无凭据（可辨识，不抛错）。
import type { KnowledgeEntryType } from '@storyforge/contracts';

/** 类型判定输入：标题 / 原文 / 可选文件名（文件名当前不参与 few-shot 构建，保留供后续使用） */
export interface TypeDetectionInput {
  title?: string;
  rawContent: string;
  fileName?: string;
  /**
   * 模型配置中心 P3 收敛子项：逐请求模型覆盖（knowledge_agent scope 解析结果）。
   * 可选：未传（开关关闭 / 解析失败 / Mock）沿用既有 env 静态模型，零行为变化。
   */
  model?: string;
  /**
   * 模型配置中心 P3b：cURL 条目逐请求 chat 覆盖（CurlOpenAiChatClient.chat 绑定）。
   * 可选：cURL 条目时传入（与 model 同时生效）；未传（普通 Provider / env）沿用既有依赖 chat。
   * 仅覆盖当前调用，绝不修改 provider 单例状态。
   */
  chatOverride?: (input: { system: string; user: string; model?: string }) => Promise<string>;
}

/** 类型判定输出：type 为 null 表示无判定（无凭据 / 非法 JSON / 校验失败），不抛错、可辨识 */
export interface TypeDetectionResult {
  type: KnowledgeEntryType | null;
  confidence: number;
  reason: string;
}

/**
 * 类型判定端口（KnowledgeTypeDetection）。
 * M3c-3 判定链路入口（§5.1）：有 LLM 凭据 → Few-shot 判定；无凭据 / 失败 → 空结果由上层规则兜底。
 */
export interface KnowledgeTypeDetectionPort {
  detectType(input: TypeDetectionInput): Promise<TypeDetectionResult>;
}

export const KNOWLEDGE_TYPE_DETECTION = Symbol('KNOWLEDGE_TYPE_DETECTION');
