import {
  SUBGRAPH_MAX_EDGES,
  type SubgraphBudget,
  type SubgraphEdge,
  type SubgraphNode,
  type SubgraphReason
} from '@storyforge/contracts';

// M3c-7 T06 渲染与预算降级（技术方案 §6.2/§6.3、任务规划 T06、门禁 G3）
// 真源：子图注入自动化构建流程 §阶段 5/6/7
// - 固定三块模板：【在场角色人设】【关系约束】【硬禁止】；空块省略标题
// - 中心角色（focus）personality 5 条、保留 speech_style；邻居 2 条
// - 缺失档案只输出「name（未建档）」，不编造（D12）
// - 预算：按 code point 计数（中文 1 字、英文 1 字符）；超限按 7 步阶梯降级，
//   每步重序列化；标签加成存在时在「去 ally」之后插一步「丢未加分的非种子/P0 端点」（标签设计 §4.3）
// - 渲染只读字段，不调用 LLM；每次降级 meta.truncated=true 并记 reasons（D09）

const FOCUS_PERSONALITY_LIMIT = 5;
const NEIGHBOR_PERSONALITY_LIMIT = 2;
const DEGRADED_PERSONALITY_LIMIT = 1;
const SPEECH_STYLE_MAX = 30;

export interface RenderSubgraphParams {
  nodes: SubgraphNode[];
  edges: SubgraphEdge[];
  budget: SubgraphBudget;
  focusCharacterIds: readonly string[];
  /** T05 节点加成；存在 >0 时启用标签降级步（§4.3 第 3.5 步） */
  nodeBoost?: Map<string, number>;
}

export interface RenderOutcome {
  rendered: string;
  /** 渲染后字符数（code point） */
  used: number;
  /** 是否因降级/截断改变了内容 */
  truncated: boolean;
  degraded: boolean;
  /** 已执行的降级步 key，便于排查（meta 不直接暴露，日志与测试用） */
  applied_steps: string[];
  reasons: SubgraphReason[];
}

interface RenderOptions {
  dropTypes: Set<string>;
  neighborWordOnly: boolean;
  dropNonSeedCards: boolean;
  p0Only: boolean;
  focusOnly: boolean;
  omitRelations: boolean;
}

interface RenderState {
  nodes: SubgraphNode[];
  edges: SubgraphEdge[];
  options: RenderOptions;
}

const BASE_OPTIONS: RenderOptions = {
  dropTypes: new Set<string>(),
  neighborWordOnly: false,
  dropNonSeedCards: false,
  p0Only: false,
  focusOnly: false,
  omitRelations: false
};

/**
 * 序列化并做预算校验：超限按阶梯降级，返回最终文本与用量。
 * 预算内直接返回原文，不产生 reasons。
 */
export function renderSubgraph(params: RenderSubgraphParams): RenderOutcome {
  const focusSet = new Set(params.focusCharacterIds);
  let state: RenderState = { nodes: params.nodes, edges: params.edges, options: BASE_OPTIONS };
  let rendered = serialize(state, focusSet);
  if (countChars(rendered) <= params.budget) {
    return {
      rendered,
      used: countChars(rendered),
      truncated: false,
      degraded: false,
      applied_steps: [],
      reasons: []
    };
  }

  const applied: string[] = [];
  for (const step of degradationSteps()) {
    const next = step.apply(state, { focusSet, nodeBoost: params.nodeBoost });
    if (!next) continue;
    state = next;
    applied.push(step.key);
    rendered = serialize(state, focusSet);
    if (countChars(rendered) <= params.budget) break;
  }

  const used = countChars(rendered);
  const overBudget = used > params.budget;
  return {
    rendered,
    used,
    truncated: applied.length > 0,
    degraded: applied.length > 0,
    applied_steps: applied,
    // 仍未压进预算时按 §8 记 budget_exceeded（此时已只剩 focus 人设）
    reasons: overBudget ? ['budget_exceeded'] : []
  };
}

interface StepContext {
  focusSet: ReadonlySet<string>;
  nodeBoost?: Map<string, number> | undefined;
}

interface DegradationStep {
  key: string;
  /** 返回 undefined 表示该步对本图无改动（不记入 applied_steps） */
  apply: (state: RenderState, context: StepContext) => RenderState | undefined;
}

function degradationSteps(): DegradationStep[] {
  return [
    { key: 'drop_other', apply: (state) => dropTypes(state, 'other') },
    { key: 'drop_faction', apply: (state) => dropTypes(state, 'faction') },
    { key: 'drop_ally', apply: (state) => dropTypes(state, 'ally') },
    // 标签设计 §4.3 第 3.5 步：优先丢 boost=0 且非种子、非 P0/P1 端点的节点
    { key: 'drop_unboosted', apply: (state, context) => dropUnboosted(state, context.nodeBoost) },
    { key: 'neighbor_word_only', apply: (state, context) => degradeNeighborCards(state, context) },
    { key: 'drop_non_seed_cards', apply: (state, context) => degradeNonSeedCards(state, context) },
    { key: 'p0_only', apply: (state) => degradeP0Only(state) },
    { key: 'focus_only_omitted_relations', apply: (state) => degradeFocusOnly(state) }
  ];
}

function dropTypes(state: RenderState, relationType: string): RenderState | undefined {
  if (!state.edges.some((edge) => edge.relation_type === relationType)) return undefined;
  const options = { ...state.options, dropTypes: new Set([...state.options.dropTypes, relationType]) };
  return { ...state, options };
}

/** 降级第 4 步：邻居性格只留 1 词并去 speech_style（中心角色不动） */
function degradeNeighborCards(state: RenderState, context: StepContext): RenderState | undefined {
  const affected = state.nodes.some(
    (node) =>
      !context.focusSet.has(node.character_id) &&
      (node.speech_style !== null || personalityTraits(node.personality).length > 1)
  );
  if (!affected) return undefined;
  return patchOptions(state, { neighborWordOnly: true });
}

/** 降级第 5 步：去掉非种子节点人设卡 */
function degradeNonSeedCards(state: RenderState, context: StepContext): RenderState | undefined {
  const affected = state.nodes.some(
    (node) => !node.is_seed && !context.focusSet.has(node.character_id) && !node.profile_missing
  );
  if (!affected) return undefined;
  return patchOptions(state, { dropNonSeedCards: true });
}

/** 降级第 6 步：只留 P0 边 + focus 人设卡 */
function degradeP0Only(state: RenderState): RenderState | undefined {
  const hasNonP0 = state.edges.some((edge) => edge.priority !== 'P0');
  const hasOtherNode = state.nodes.length > 1;
  if (!hasNonP0 && !hasOtherNode) return undefined;
  return patchOptions(state, { p0Only: true, focusOnly: true });
}

/** 降级第 7 步：只留 focus 人设，关系块改为省略提示 */
function degradeFocusOnly(state: RenderState): RenderState | undefined {
  if (state.options.omitRelations) return undefined;
  return patchOptions(state, { focusOnly: true, omitRelations: true });
}

function patchOptions(state: RenderState, patch: Partial<RenderOptions>): RenderState {
  return { ...state, options: { ...state.options, ...patch } };
}

/** 丢掉标签零加成的纯邻居及其边；无标签加成时 no-op */
function dropUnboosted(state: RenderState, nodeBoost?: Map<string, number>): RenderState | undefined {
  if (!nodeBoost || nodeBoost.size === 0) return undefined;
  if (![...nodeBoost.values()].some((value) => value > 0)) return undefined;

  const protectedIds = new Set<string>();
  for (const edge of state.edges) {
    if (edge.priority === 'P0' || edge.priority === 'P1') {
      protectedIds.add(edge.source_id);
      protectedIds.add(edge.target_id);
    }
  }
  const kept = state.nodes.filter(
    (node) =>
      node.is_seed || (nodeBoost.get(node.character_id) ?? 0) > 0 || protectedIds.has(node.character_id)
  );
  const keptIds = new Set(kept.map((node) => node.character_id));
  return {
    ...state,
    nodes: kept,
    edges: state.edges.filter((edge) => keptIds.has(edge.source_id) && keptIds.has(edge.target_id))
  };
}

function serialize(state: RenderState, focusSet: ReadonlySet<string>): string {
  const nameById = new Map(state.nodes.map((node) => [node.character_id, node.name]));
  const edges = visibleEdges(state, nameById);
  const blocks = [
    personaBlock(state, focusSet),
    relationBlock(state, edges, nameById),
    hardRuleBlock(state, edges, nameById)
  ].filter((block): block is string => block.length > 0);
  return blocks.join('\n\n');
}

function personaBlock(state: RenderState, focusSet: ReadonlySet<string>): string {
  const lines: string[] = [];
  for (const node of state.nodes) {
    const focused = focusSet.has(node.character_id);
    if (state.options.focusOnly && !focused) continue;
    if (state.options.dropNonSeedCards && !node.is_seed) continue;
    lines.push(formatCard(node, state.options, focused));
  }
  if (lines.length === 0) return '';
  return ['【在场角色人设】（来自知识库，请严格遵守）', ...lines].join('\n');
}

function formatCard(node: SubgraphNode, options: RenderOptions, focused: boolean): string {
  if (node.profile_missing) return `- ${node.name}（未建档）`;

  const limit = options.neighborWordOnly && !focused
    ? DEGRADED_PERSONALITY_LIMIT
    : focused
      ? FOCUS_PERSONALITY_LIMIT
      : NEIGHBOR_PERSONALITY_LIMIT;
  const traits = personalityTraits(node.personality).slice(0, limit);
  const parts = [node.name];
  if (node.identity) parts.push(node.identity);
  if (traits.length > 0) parts.push(traits.join('、'));
  // 降级第 4 步：邻居去 speech_style，中心角色保留
  if (!(options.neighborWordOnly && !focused)) {
    const speech = shortSpeechStyle(node.speech_style);
    if (speech) parts.push(speech);
  }
  return `- ${parts.join('｜')}`;
}

function visibleEdges(state: RenderState, nameById: Map<string, string>): SubgraphEdge[] {
  return state.edges
    .filter((edge) => !state.options.dropTypes.has(edge.relation_type))
    .filter((edge) => !state.options.p0Only || edge.priority === 'P0')
    .filter((edge) => nameById.has(edge.source_id) && nameById.has(edge.target_id))
    .slice(0, SUBGRAPH_MAX_EDGES);
}

function relationBlock(
  state: RenderState,
  edges: readonly SubgraphEdge[],
  nameById: Map<string, string>
): string {
  if (state.options.omitRelations) {
    return '【关系约束】\n（关系过多已省略，请仅按人设写作）';
  }
  if (edges.length === 0) return '';
  const lines = edges.map((edge) => {
    const from = nameById.get(edge.source_id) ?? '';
    const to = nameById.get(edge.target_id) ?? '';
    const arrow = edge.directed ? '→' : '—';
    return `- ${from} —[${edge.label}]${arrow} ${to}`;
  });
  return ['【关系约束】', ...lines].join('\n');
}

/** 硬禁止：仅由最终可见的 P0/P1 边生成；同一对同一规则只出一条（流程 §6.1） */
function hardRuleBlock(
  state: RenderState,
  edges: readonly SubgraphEdge[],
  nameById: Map<string, string>
): string {
  if (state.options.omitRelations) return '';
  const rules: string[] = [];
  const seen = new Set<string>();
  const push = (key: string, text: string): void => {
    if (seen.has(key)) return;
    seen.add(key);
    rules.push(`- ${text}`);
  };

  for (const edge of edges) {
    const from = nameById.get(edge.source_id) ?? '';
    const to = nameById.get(edge.target_id) ?? '';
    const pair = [edge.source_id, edge.target_id].sort().join('|');
    switch (edge.relation_type) {
      case 'enemy':
        push(`enemy|${pair}`, `不得将「${from}」与「${to}」写成已和解或主动同盟（除非用户剧情明确要求）`);
        break;
      case 'mentor':
        if (edge.directed) {
          push(`mentor|${edge.source_id}|${edge.target_id}`, `不得颠倒「${from}」与「${to}」的师徒方向`);
        } else {
          push(`mentor|${pair}`, `不得颠倒「${from}」与「${to}」的师徒关系`);
        }
        break;
      case 'romance':
        push(`romance|${pair}`, `不得无依据地取消「${from}」与「${to}」之间的爱慕/伴侣关系`);
        break;
      default:
        break;
    }
  }
  if (rules.length === 0) return '';
  return ['【硬禁止】', ...rules].join('\n');
}

/** 性格按顿号/分号/换行切分成可枚举的前 N 条（不按逗号切，避免把整句性格拆碎） */
function personalityTraits(personality: string): string[] {
  return personality
    .split(/[、；;\n]+/)
    .map((trait) => trait.trim())
    .filter((trait) => trait.length > 0);
}

/** speech_style 取首句并截到 30 字（流程 §阶段 5） */
function shortSpeechStyle(speechStyle: string | null): string | null {
  if (!speechStyle) return null;
  const firstSentence = speechStyle.split(/[。！？!?\n]/)[0]?.trim() ?? '';
  if (firstSentence.length === 0) return null;
  return firstSentence.slice(0, SPEECH_STYLE_MAX);
}

/** 字符计数：中文 1 字、英文 1 字符（按 code point，避免表情/生僻字算两个） */
export function countChars(text: string): number {
  return [...text].length;
}
