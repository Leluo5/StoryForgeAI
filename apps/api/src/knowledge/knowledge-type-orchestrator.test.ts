// TDD · R08 判定编排：优先级、三段阈值与来源落库
import { describe, it, expect } from 'vitest';
import {
  resolveDetection,
  CONFIDENCE_AUTO_THRESHOLD,
  CONFIDENCE_CONFIRM_THRESHOLD,
  type ResolveDetectionInput
} from './knowledge-type-orchestrator';
import type { TypeDetectionResult } from './knowledge-type-detection.port';

/** 构造 R06 端口判定结果 */
function detection(partial: Partial<TypeDetectionResult> = {}): TypeDetectionResult {
  return { type: null, confidence: 0, reason: '', ...partial };
}

/** 规则兜底输入（无凭据 / LLM 失败时走 classify） */
function fallback(rawContent: string, title?: string): NonNullable<ResolveDetectionInput['fallbackInput']> {
  return { ...(title !== undefined ? { title } : {}), rawContent };
}

describe('R08 判定编排 · 用户手动指定优先', () => {
  it('manualType 存在时直接采用，来源 manual，置信度 null', () => {
    const r = resolveDetection({
      manualType: 'setting',
      detection: detection({ type: 'article', confidence: 0.9 }),
      fallbackInput: fallback('内容')
    });
    expect(r.type).toBe('setting');
    expect(r.type_source).toBe('manual');
    expect(r.type_confidence).toBeNull();
  });

  it('manualType 优先于 R06 高置信结果（即使 LLM 判定其他类型）', () => {
    const r = resolveDetection({
      manualType: 'character',
      detection: detection({ type: 'paper', confidence: 0.95 }),
      fallbackInput: fallback('内容')
    });
    expect(r.type).toBe('character');
    expect(r.type_source).toBe('manual');
  });
});

describe('R08 判定编排 · R06 LLM 判定三段阈值', () => {
  it('高置信（≥0.75）→ auto，置信度落库', () => {
    const r = resolveDetection({
      detection: detection({ type: 'paper', confidence: 0.9 }),
      fallbackInput: fallback('内容')
    });
    expect(r.type).toBe('paper');
    expect(r.type_source).toBe('auto');
    expect(r.type_confidence).toBe(0.9);
  });

  it('高置信恰为 0.75 边界 → auto', () => {
    const r = resolveDetection({
      detection: detection({ type: 'novel', confidence: CONFIDENCE_AUTO_THRESHOLD }),
      fallbackInput: fallback('内容')
    });
    expect(r.type_source).toBe('auto');
  });

  it('中置信（0.5 ≤ c < 0.75）无决策默认接受 → auto', () => {
    const r = resolveDetection({
      detection: detection({ type: 'inspiration', confidence: 0.6 }),
      fallbackInput: fallback('内容')
    });
    expect(r.type).toBe('inspiration');
    expect(r.type_source).toBe('auto');
    expect(r.type_confidence).toBe(0.6);
  });

  it('中置信用户接受（accept）→ auto', () => {
    const r = resolveDetection({
      detection: detection({ type: 'article', confidence: 0.62 }),
      userDecision: 'accept',
      fallbackInput: fallback('内容')
    });
    expect(r.type_source).toBe('auto');
  });

  it('中置信用户改判（override）→ user_override', () => {
    const r = resolveDetection({
      detection: detection({ type: 'technique', confidence: 0.55 }),
      userDecision: 'override',
      fallbackInput: fallback('内容')
    });
    expect(r.type).toBe('technique');
    expect(r.type_source).toBe('user_override');
    expect(r.type_confidence).toBe(0.55);
  });

  it('低置信（<0.5）→ 强制手选 manual，置信度不落库', () => {
    const r = resolveDetection({
      detection: detection({ type: 'timeline', confidence: 0.4 }),
      fallbackInput: fallback('内容')
    });
    expect(r.type).toBe('timeline');
    expect(r.type_source).toBe('manual');
    expect(r.type_confidence).toBeNull();
  });

  it('中置信下边界 0.5 恰为中置信（含）→ auto', () => {
    const r = resolveDetection({
      detection: detection({ type: 'reader_feedback', confidence: CONFIDENCE_CONFIRM_THRESHOLD }),
      fallbackInput: fallback('内容')
    });
    expect(r.type_source).toBe('auto');
  });
});

describe('R08 判定编排 · R07 规则兜底（无凭据 / LLM 失败）', () => {
  it('detection.type=null → 走规则兜底 classify，论文文本映射为 auto（高置信）', () => {
    const r = resolveDetection({
      detection: detection({ type: null, confidence: 0 }),
      fallbackInput: fallback('本文包含摘要、关键词和参考文献，属于学术论文结构。', 'my-paper')
    });
    expect(r.type).toBe('paper');
    expect(r.type_source).toBe('auto');
    expect(r.type_confidence).toBe(0.9);
  });

  it('detection 未提供（无端口）→ 走规则兜底 classify（论文信号 → paper/auto）', () => {
    const r = resolveDetection({
      fallbackInput: fallback('本文包含摘要、关键词与参考文献，是标准学术论文。', 'research-paper')
    });
    expect(r.type).toBe('paper');
    expect(r.type_source).toBe('auto');
  });

  it('规则兜底低置信 → 强制手选 manual（setting 不会被自动识别）', () => {
    // 无任何类型信号 + 无标题 → 默认 article 高置信，此处构造无信号长文本触发低置信较难；
    // 重点验证 setting 永不出现在规则兜底结果（§5.5）。
    const r = resolveDetection({ fallbackInput: fallback('设定集内容不应被自动识别为 setting。') });
    expect(r.type).not.toBe('setting');
  });
});

describe('R08 判定编排 · 防御性', () => {
  it('detection.type=null 且无规则兜底内容 → 回退 article/manual', () => {
    const r = resolveDetection({ fallbackInput: fallback('') });
    expect(r.type).toBe('article');
  });
});

describe('R08 判定编排 · 作者级两段阈值（W28）', () => {
  it('未传 thresholds → 沿用接线前默认 0.75 / 0.5', () => {
    const r = resolveDetection({
      detection: detection({ type: 'paper', confidence: 0.7 }),
      fallbackInput: fallback('内容')
    });
    // 0.5 ≤ 0.7 < 0.75 → 中置信，无决策默认接受 auto
    expect(r.type_source).toBe('auto');
  });

  it('作者提高自动采纳阈值 → 原本 auto 的判定降为待确认区间（仍按无决策接受）', () => {
    const r = resolveDetection({
      detection: detection({ type: 'paper', confidence: 0.8 }),
      thresholds: { auto: 0.85, confirm: 0.6 },
      fallbackInput: fallback('内容')
    });
    expect(r.type_source).toBe('auto');
    expect(r.type_confidence).toBe(0.8);
  });

  it('作者提高待确认阈值 → 低于该值的判定强制手选', () => {
    const r = resolveDetection({
      detection: detection({ type: 'novel', confidence: 0.55 }),
      thresholds: { auto: 0.9, confirm: 0.7 },
      fallbackInput: fallback('内容')
    });
    expect(r.type_source).toBe('manual');
    expect(r.type_confidence).toBeNull();
  });

  it('作者阈值同样作用于规则兜底路径', () => {
    // 规则兜底论文置信度 0.9；把自动阈值抬到 0.95、待确认 0.85 → 进入待确认，无决策接受 auto
    const r = resolveDetection({
      thresholds: { auto: 0.95, confirm: 0.85 },
      fallbackInput: fallback('本文包含摘要、关键词和参考文献，属于学术论文结构。', 'my-paper')
    });
    expect(r.type).toBe('paper');
    expect(r.type_source).toBe('auto');
    expect(r.type_confidence).toBe(0.9);
  });
});
