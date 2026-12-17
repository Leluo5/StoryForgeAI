import type { SelectionKind } from '../types';

// ───────────────────────────── 选区语义分类器（M3c-14 T01） ─────────────────────────────
// 真源：M3c-14 02-技术方案 §三（判定顺序与阈值）+ 设计 §二。
// 约束：
// - 纯函数：只读输入，不访问 store / 不发请求 / 不引入分词库，便于单测与性能门禁；
// - 置信度 <0.6 一律返回 null（不插推荐动作，SEL-02）；
// - 选区 >5,000 字直接跳过（SEL-03），菜单仍正常打开；
// - 单次分类目标 ≤5ms（≤10,000 字），超出预算由测试门禁拦截。

/** 推荐插入的置信度门槛（02 §3.2：<0.6 不插推荐） */
export const SELECTION_CONFIDENCE_THRESHOLD = 0.6;

/** 分类上限：超过该字数跳过分类（02 §3.3） */
export const MAX_CLASSIFY_CHARS = 5000;

/** 实体命中信号（由 T03 的实体索引提供；分类器只消费置信度与类型） */
export interface EntityHitSignal {
  kind: 'character' | 'setting';
  id: string;
  confidence: number;
}

/** 分类输入信号（02 §3.1） */
export interface SelectionSignals {
  text: string;
  /** 选区跨越的文本块数（按快照 text 的换行分段计） */
  blockCount: number;
  /** 引号字符占比（引号数 / 总字符数） */
  quoteDensity: number;
  /** 说/道/问/喊 等对话动词命中数 */
  speechVerbHits: number;
  /** 感官与形容词词表命中数 */
  sensoryHits: number;
  entityHits: readonly EntityHitSignal[];
}

/** 分类结果（02 §3.1） */
export interface SelectionClassification {
  kind: SelectionKind | null;
  confidence: number;
}

/** 对话动词词表（本地规则，不引入分词） */
const SPEECH_VERBS = ['说', '道', '问', '喊', '答', '嚷', '喃喃', '嘀咕', '低声', '笑道', '喝问', '回答', '追问'] as const;

/** 感官与形容词词表：视觉/听觉/嗅觉/味觉/触觉 + 冷暖光影 */
const SENSORY_WORDS = [
  '看', '望', '听', '闻', '尝', '触', '摸', '冷', '热', '暖', '湿', '干', '香', '臭', '苦', '甜', '酸', '辣',
  '风', '光', '影', '声', '气息', '味道', '温度', '颤抖', '刺痛', '昏', '暗', '亮', '沉', '轻',
] as const;

/** 引号字符（中英文；只统计数量，不做配对校验） */
const QUOTE_PATTERN = /[“”「」『』"']/g;

/** 统计选区跨越的文本块数：快照 text 以 '\n' 分隔块（captureSnapshot 口径） */
export function countBlocks(text: string): number {
  if (!text) return 0;
  let count = 0;
  for (const line of text.split('\n')) {
    if (line.trim().length > 0) count += 1;
  }
  return count;
}

/** 统计词表命中次数（子串出现次数，重叠不重复计数） */
function countHits(text: string, words: readonly string[]): number {
  let hits = 0;
  for (const word of words) {
    let index = text.indexOf(word);
    while (index >= 0) {
      hits += 1;
      index = text.indexOf(word, index + word.length);
    }
  }
  return hits;
}

/** 引号密度：引号字符数 / 字符总数（空串为 0） */
export function quoteDensity(text: string): number {
  if (!text) return 0;
  const matches = text.match(QUOTE_PATTERN);
  return (matches?.length ?? 0) / text.length;
}

/** 从选区文本与实体命中计算信号（纯函数） */
export function computeSelectionSignals(input: {
  text: string;
  entityHits?: readonly EntityHitSignal[];
  blockCount?: number;
}): SelectionSignals {
  const { text } = input;
  return {
    text,
    blockCount: input.blockCount ?? countBlocks(text),
    quoteDensity: quoteDensity(text),
    speechVerbHits: countHits(text, SPEECH_VERBS),
    sensoryHits: countHits(text, SENSORY_WORDS),
    entityHits: input.entityHits ?? [],
  };
}

/** 取某类实体命中的最高置信度；无命中为 0 */
function topEntityConfidence(signals: SelectionSignals, kind: EntityHitSignal['kind']): number {
  let top = 0;
  for (const hit of signals.entityHits) {
    if (hit.kind === kind && hit.confidence > top) top = hit.confidence;
  }
  return top;
}

/**
 * 判定顺序（02 §3.2）：跨段 → 人名 → 设定词 → 对话 → 描写段。
 * 命中即返回；全部未达门槛返回 `{ kind: null, confidence: 0 }`。
 */
export function classifySelection(signals: SelectionSignals): SelectionClassification {
  // 1) 跨段：跨 ≥3 个文本块，置信度 0.6–0.9 随块数递增
  if (signals.blockCount >= 3) {
    return { kind: 'cross-block', confidence: Math.min(0.9, 0.6 + 0.1 * (signals.blockCount - 3)) };
  }

  // 2) 人名：角色命中且置信度 ≥0.6
  const characterConfidence = topEntityConfidence(signals, 'character');
  if (characterConfidence >= SELECTION_CONFIDENCE_THRESHOLD) {
    return { kind: 'character-name', confidence: characterConfidence };
  }

  // 3) 设定词：设定命中且置信度 ≥0.6
  const settingConfidence = topEntityConfidence(signals, 'setting');
  if (settingConfidence >= SELECTION_CONFIDENCE_THRESHOLD) {
    return { kind: 'setting-term', confidence: settingConfidence };
  }

  // 4) 对话：引号密度 ≥0.12 且至少 1 个对话动词
  if (signals.quoteDensity >= 0.12 && signals.speechVerbHits >= 1) {
    const confidence = Math.min(0.95, 0.6 + signals.quoteDensity * 0.5 + Math.min(0.15, signals.speechVerbHits * 0.05));
    return { kind: 'dialogue', confidence };
  }

  // 5) 描写段：感官词 ≥2 且无对话引号
  if (signals.sensoryHits >= 2 && signals.quoteDensity < 0.12) {
    return { kind: 'description', confidence: Math.min(0.9, 0.6 + 0.05 * (signals.sensoryHits - 2)) };
  }

  return { kind: null, confidence: 0 };
}

/**
 * 分类入口（菜单打开时调用）：超过 5,000 字直接跳过（返回 null），不抛错、不阻塞。
 * 传入空文本同样返回 null（无选区不插推荐）。
 */
export function classifySelectionText(input: {
  text: string;
  entityHits?: readonly EntityHitSignal[];
}): SelectionClassification {
  if (!input.text || input.text.length > MAX_CLASSIFY_CHARS) return { kind: null, confidence: 0 };
  const result = classifySelection(computeSelectionSignals(input));
  return result.confidence >= SELECTION_CONFIDENCE_THRESHOLD ? result : { kind: null, confidence: 0 };
}
