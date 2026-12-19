// M3c-3 知识库 R08 判定链路编排：优先级、三段阈值与来源落库
// 依据：docs/04-功能交付档案/M3c-3-知识库/06-设计更新-11类扩展与判定重构.md §5.1、§5.3、§5.4、§5.5
//
// 职责（编排完整判定链路）：
//   ① 用户手动指定优先，直接采用 → type_source='manual'
//   ② 有凭据走 R06 端口（LLM Few-shot），否则规则兜底 R07（classify.ts）
//   ③ 三段阈值分流：
//        confidence ≥ 0.75        → 直接采用（auto）
//        0.5 ≤ confidence < 0.75  → 弹确认框，用户接受→auto / 改判→user_override
//        confidence < 0.5 或无判定 → 强制手选（manual）
//   ④ 返回 { type, type_source, type_confidence } 供落库
//   ⑤ LLM 调用抛错 → 静默回退规则路径（不向客户端报错）
//
// 边界：本模块为**纯编排逻辑**（可单测），不触碰 DB/HTTP；落库由调用方（entries.service）
//       在事务内完成。规则兜底路径下 setting 不会被自动识别（规则表无 setting 分支）。

import type { KnowledgeEntryType } from '@storyforge/contracts';
import type { TypeDetectionResult } from './knowledge-type-detection.port';
import { classifyEntryType, mapRuleConfidenceToScore } from './classify';
import {
  DEFAULT_KNOWLEDGE_CONFIDENCE_THRESHOLDS,
  type KnowledgeConfidenceThresholds
} from '../feature-settings/feature-limits';

// ───────────────────────────── 阈值常量（06 §5.3） ─────────────────────────────
// 默认值仍导出供既有消费方引用；W28 起调用方可按作者生效值传入 thresholds。
/** 高置信：直接采用（auto） */
export const CONFIDENCE_AUTO_THRESHOLD = DEFAULT_KNOWLEDGE_CONFIDENCE_THRESHOLDS.auto;
/** 中置信：弹确认框（0.5 ≤ c < 0.75） */
export const CONFIDENCE_CONFIRM_THRESHOLD = DEFAULT_KNOWLEDGE_CONFIDENCE_THRESHOLDS.confirm;

/** 判定来源三值（与契约/实体一致） */
export type TypeSource = 'auto' | 'manual' | 'user_override';

/** 用户在中置信区间的决策 */
export type UserDecision = 'accept' | 'override';

/** 编排输出：类型 + 来源 + 置信度（供落库） */
export interface DetectionResolution {
  type: KnowledgeEntryType;
  type_source: TypeSource;
  /** 判定时刻置信度（0~1）；无判定来源时为 null（低置信强制手选 / 用户手动指定） */
  type_confidence: number | null;
}

/** 编排输入 */
export interface ResolveDetectionInput {
  /** 用户手动指定的类型（最高优先级；存在即采用） */
  manualType?: KnowledgeEntryType;
  /** R06 端口判定结果；type=null 表示无判定（无凭据 / 失败 / 非法 JSON） */
  detection?: TypeDetectionResult;
  /** 用户在中置信区间的决策（由前端确认框回调传入） */
  userDecision?: UserDecision;
  /** 规则兜底输入（title/fileName/rawContent），无 detection 或 detection.type=null 时用于 classify */
  fallbackInput?: { title?: string; fileName?: string; rawContent: string };
  /**
   * 作者级两段阈值（knowledge.confidence_auto_threshold / confidence_confirm_threshold）。
   * 缺省时用注册表默认 0.75 / 0.5，与接线前行为一致。
   */
  thresholds?: KnowledgeConfidenceThresholds;
}

/**
 * 判定编排纯函数（06 §5.3 三段阈值 + §5.5 setting 规则）。
 * 返回可落库的 { type, type_source, type_confidence }。
 *
 * 优先级：
 *   1. 用户手动指定（manualType）→ manual（最高优先，直接采用）
 *   2. R06 LLM 判定（detection.type 非 null）→ 按阈值分流
 *   3. R06 无判定 / 调用失败 → 规则兜底 classify → 映射数值 → 同一阈值分流
 */
export function resolveDetection(input: ResolveDetectionInput): DetectionResolution {
  const thresholds = input.thresholds ?? DEFAULT_KNOWLEDGE_CONFIDENCE_THRESHOLDS;

  // ① 用户手动指定：最高优先级，直接采用（manual）
  if (input.manualType) {
    return { type: input.manualType, type_source: 'manual', type_confidence: null };
  }

  // ② R06 LLM 判定可用 → 按阈值分流
  if (input.detection?.type) {
    return resolveByConfidence(input.detection, thresholds, input.userDecision);
  }

  // ③ 无凭据 / LLM 失败 → 规则兜底（classify），映射数值，同一阈值分流
  const rule = classifyEntryType({
    ...(input.fallbackInput?.title !== undefined ? { title: input.fallbackInput.title } : {}),
    ...(input.fallbackInput?.fileName !== undefined ? { fileName: input.fallbackInput.fileName } : {}),
    rawContent: input.fallbackInput?.rawContent ?? ''
  });
  const ruleDetection: TypeDetectionResult = {
    type: rule.type,
    confidence: mapRuleConfidenceToScore(rule.confidence),
    reason: rule.reasons.join('；') || rule.warnings.join('；')
  };
  return resolveByConfidence(ruleDetection, thresholds, input.userDecision);
}

/**
 * 三段阈值分流（06 §5.3）：
 *   confidence ≥ 0.75        → auto
 *   0.5 ≤ confidence < 0.75  → 用户决策：accept→auto / override→user_override
 *   confidence < 0.5         → manual（强制手选）
 *
 * 注意（§5.5）：规则兜底路径下 setting 不会被自动识别——classify 的规则表无 setting 分支，
 * 因此 rule.type 永不等于 setting；此处不额外拦截（保证纯函数、可单测）。
 */
function resolveByConfidence(
  detection: TypeDetectionResult,
  thresholds: KnowledgeConfidenceThresholds,
  userDecision?: UserDecision
): DetectionResolution {
  const { type, confidence } = detection;

  // 无判定结果（type=null 不应到达此处，防御性回退手选）
  if (!type) {
    return { type: 'article', type_source: 'manual', type_confidence: null };
  }

  // 高置信：直接采用（auto）
  if (confidence >= thresholds.auto) {
    return { type, type_source: 'auto', type_confidence: confidence };
  }

  // 中置信：弹确认框（confirm ≤ c < auto）
  if (confidence >= thresholds.confirm) {
    // 用户接受 → auto；改判 → user_override；无决策（如创建时未弹框）默认接受
    const source: TypeSource = userDecision === 'override' ? 'user_override' : 'auto';
    return { type, type_source: source, type_confidence: confidence };
  }

  // 低置信 / 无法判定：强制手选（manual），置信度不落库（来源不可信）
  return { type, type_source: 'manual', type_confidence: null };
}

// ═══════════════════════════════════════════════════════════════════════
// 创建 / 改判链路的便捷封装（供 entries.service 在事务内调用）
// ═══════════════════════════════════════════════════════════════════════

/** 创建路径的编排结果（含是否需要弹确认框的信号，供 controller 决策） */
export interface CreateDetectionOutcome {
  resolution: DetectionResolution;
  /** 命中中置信区间（需前端弹确认框） */
  needsConfirmation: boolean;
  /** 中置信时的推荐类型与 reason（供确认框展示） */
  recommendation?: { type: KnowledgeEntryType; reason: string };
}
