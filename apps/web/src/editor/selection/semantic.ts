import {
  SELECTION_CROSS_BLOCK_MIN_BLOCKS,
  SELECTION_MAX_CLASSIFY_CHARS,
  SELECTION_THRESHOLDS_DEFAULT,
  type SelectionCharacterEntry,
  type SelectionKnowledgeEntry,
  type SelectionRecommendation,
  type SelectionSemanticType,
  type SelectionThresholds
} from '@storyforge/contracts';
import type { EditorView } from 'prosemirror-view';

// W22 语义化（P2）· 本地选区分类器
// 真源：选区菜单强化设计-P1P2 §二 + 产品口径 6/7。
// 约束：
//   - 纯函数，不触碰 DOM / 网络 / LLM；菜单打开时同步执行（150ms 预算内）；
//   - 只产出推荐信号，不重排主组动作；
//   - 阈值可配置（默认语义 0.6 / 人名 0.7），低于阈值不插动作；
//   - 选区 > 5000 字：语义分类与「跨段」信号都跳过。

/** 对话特征：引号对（中文/英文） */
const QUOTE_PAIR = /「[^」]{1,400}」|“[^”]{1,400}”|"[^"\n]{1,400}"/g;
/** 对话特征：言说动词 */
const DIALOGUE_VERBS = /(说|道|问|答|喊|叫|笑|叹|应|嘀咕|低声|冷声|怒道|喃喃)/g;
/** 描写特征：五感/环境感官词（粗粒度，只做密度信号） */
const SENSORY_WORDS =
  /(光|影|风|雨|雪|雾|香|味|声|响|色|冷|热|湿|干|亮|暗|柔软|粗糙|刺鼻|甘甜|苦涩|寒冷|温暖|看|听|闻|触|嗅)/g;

/** 分类输入：选区文本 + 块数 + 合并后的实体索引 */
export interface SemanticInput {
  text: string;
  /** 选区覆盖的顶层文本块数（ProseMirror 顶层节点） */
  blockCount: number;
  characters?: readonly SelectionCharacterEntry[] | undefined;
  knowledge?: readonly SelectionKnowledgeEntry[] | undefined;
  thresholds?: SelectionThresholds | undefined;
}

/** 分类结果：契约推荐字段 + 命中候选（供「名字 · 身份」与子菜单切换） */
export interface SemanticClassification extends SelectionRecommendation {
  characters: SelectionCharacterEntry[];
  knowledge: SelectionKnowledgeEntry[];
  /** 可观测信号（单测与灰度观察用） */
  signals: {
    length: number;
    blocks: number;
    quotes: number;
    dialogueVerbs: number;
    sensory: number;
  };
  /** 未插入推荐的原因（便于排查；passed_threshold=false 时必有值） */
  reason?: 'too_long' | 'empty' | 'below_threshold';
}

function countMatches(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0;
}

interface ScoredCharacter {
  entry: SelectionCharacterEntry;
  score: number;
}

/** 人名匹配：精确名 > 别名 > 前缀（设计 §3.2）；低于阈值不展示动作 */
function matchCharacters(
  text: string,
  characters: readonly SelectionCharacterEntry[],
  threshold: number
): ScoredCharacter[] {
  const normalized = text.trim();
  if (normalized.length === 0 || normalized.length > 30) return [];
  const scored: ScoredCharacter[] = [];
  for (const entry of characters) {
    let score = 0;
    if (entry.name === normalized) score = 1;
    else if (entry.aliases.includes(normalized)) score = 0.9;
    else if (normalized.length >= 2 && (entry.name.startsWith(normalized) || normalized.startsWith(entry.name))) {
      score = 0.75;
    }
    if (score > 0 && score >= threshold) scored.push({ entry, score });
  }
  return scored.sort((left, right) => right.score - left.score || left.entry.name.localeCompare(right.entry.name, 'zh'));
}

interface ScoredKnowledge {
  entry: SelectionKnowledgeEntry;
  score: number;
}

/** 设定词匹配：标题精确 > 标签精确 > 标题包含 > 标签包含（合并索引：设定集同列） */
function matchKnowledge(
  text: string,
  entries: readonly SelectionKnowledgeEntry[],
  threshold: number
): ScoredKnowledge[] {
  const normalized = text.trim();
  if (normalized.length === 0 || normalized.length > 60) return [];
  const scored: ScoredKnowledge[] = [];
  for (const entry of entries) {
    let score = 0;
    if (entry.title === normalized) score = 1;
    else if (entry.tags.includes(normalized)) score = 0.85;
    else if (normalized.length >= 2 && entry.title.includes(normalized)) score = 0.7;
    else if (normalized.length >= 2 && entry.tags.some((tag) => tag.includes(normalized))) score = 0.65;
    if (score > 0 && score >= threshold) scored.push({ entry, score });
  }
  return scored.sort((left, right) => right.score - left.score || left.entry.title.localeCompare(right.entry.title, 'zh'));
}

/** 对话置信度：引号对 + 言说动词 + 引号密度（0.4 起步，封顶 0.95） */
export function dialogueConfidence(text: string): number {
  const quotes = countMatches(text, QUOTE_PAIR);
  const verbs = countMatches(text, DIALOGUE_VERBS);
  let score = 0.4;
  if (quotes > 0) score += 0.3;
  if (verbs > 0) score += 0.2;
  score += Math.min(0.15, quotes * 0.05);
  return Number(Math.min(0.95, score).toFixed(2));
}

/** 描写置信度：感官词密度（0.45 起步，封顶 0.85；无感官词时低于默认阈值） */
export function descriptionConfidence(text: string): number {
  const sensory = countMatches(text, SENSORY_WORDS);
  const density = Math.min(1, sensory / Math.max(4, text.length / 12));
  return Number(Math.min(0.85, 0.45 + 0.4 * density).toFixed(2));
}

/**
 * 选区分类（纯函数）：
 * 优先级：人名/设定词实体命中 > 跨段（≥3 块）> 对话 > 描写。
 * 大选区（>5000 字）直接跳过语义与跨段信号，返回 skipped=true、passed_threshold=false。
 */
export function classifySelection(input: SemanticInput): SemanticClassification {
  const thresholds = input.thresholds ?? SELECTION_THRESHOLDS_DEFAULT;
  const text = input.text ?? '';
  const trimmed = text.trim();
  const signals = {
    length: text.length,
    blocks: Math.max(0, input.blockCount),
    quotes: countMatches(text, QUOTE_PAIR),
    dialogueVerbs: countMatches(text, DIALOGUE_VERBS),
    sensory: countMatches(text, SENSORY_WORDS)
  };
  const base = { signals, passed_threshold: false, skipped: false } as const;

  if (text.length > SELECTION_MAX_CLASSIFY_CHARS) {
    return {
      ...base,
      type: 'description',
      confidence: 0,
      character_ids: [],
      knowledge_entry_ids: [],
      characters: [],
      knowledge: [],
      skipped: true,
      reason: 'too_long'
    };
  }
  if (trimmed.length === 0) {
    return {
      ...base,
      type: 'description',
      confidence: 0,
      character_ids: [],
      knowledge_entry_ids: [],
      characters: [],
      knowledge: [],
      reason: 'empty'
    };
  }

  const characterMatches = matchCharacters(trimmed, input.characters ?? [], thresholds.name);
  if (characterMatches.length > 0) {
    return {
      ...base,
      type: 'name',
      confidence: characterMatches[0]!.score,
      character_ids: characterMatches.slice(0, 5).map((match) => match.entry.id),
      knowledge_entry_ids: [],
      characters: characterMatches.slice(0, 5).map((match) => match.entry),
      knowledge: [],
      passed_threshold: true
    };
  }

  const knowledgeMatches = matchKnowledge(trimmed, input.knowledge ?? [], thresholds.semantic);
  if (knowledgeMatches.length > 0) {
    return {
      ...base,
      type: 'setting',
      confidence: knowledgeMatches[0]!.score,
      character_ids: [],
      knowledge_entry_ids: knowledgeMatches.slice(0, 5).map((match) => match.entry.id),
      characters: [],
      knowledge: knowledgeMatches.slice(0, 5).map((match) => match.entry),
      passed_threshold: true
    };
  }

  const baseResult = {
    ...base,
    character_ids: [],
    knowledge_entry_ids: [],
    characters: [],
    knowledge: []
  };

  // 跨段信号（口径 7：大选区已在上方跳过）
  if (signals.blocks >= SELECTION_CROSS_BLOCK_MIN_BLOCKS) {
    return { ...baseResult, type: 'crossBlock', confidence: 0.8, passed_threshold: 0.8 >= thresholds.semantic };
  }

  const dialogue = dialogueConfidence(trimmed);
  const description = descriptionConfidence(trimmed);

  // 对话命中优先；否则回落描写（描写未过阈值时只记录类型，不插动作）
  if (dialogue >= thresholds.semantic && dialogue >= description) {
    return { ...baseResult, type: 'dialogue', confidence: dialogue, passed_threshold: true };
  }
  const passed = description >= thresholds.semantic;
  return {
    ...baseResult,
    type: 'description',
    confidence: description,
    passed_threshold: passed,
    ...(passed ? {} : { reason: 'below_threshold' as const })
  };
}

/** 选区文本覆盖的顶层块数（跨段信号用）：坐标越界或结构异常时返回 0 */
export function countSelectionBlocks(view: EditorView, from: number, to: number): number {
  try {
    const doc = view.state.doc;
    const size = doc.content.size;
    const $from = doc.resolve(Math.max(0, Math.min(from, size)));
    const $to = doc.resolve(Math.max($from.pos, Math.min(to, size)));
    return Math.max(0, $to.index(0) - $from.index(0) + 1);
  } catch {
    return 0;
  }
}

/** 便于测试/灰度观察：类型中文名 */
export const SELECTION_SEMANTIC_LABEL: Record<SelectionSemanticType, string> = {
  dialogue: '对话',
  description: '描写段',
  name: '人名',
  setting: '设定词',
  crossBlock: '跨段'
};
