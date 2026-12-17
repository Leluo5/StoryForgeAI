import type { CommandId, EntityMatch, SelectionKind, SelectionMetadata } from '../types';
import {
  classifySelectionText,
  MAX_CLASSIFY_CHARS,
  SELECTION_CONFIDENCE_THRESHOLD,
  type EntityHitSignal,
} from './selection-classifier';
import { recommendationsForKind } from './recommendations';

// ───────────────────────────── 选区元数据（M3c-14 T02） ─────────────────────────────
// 真源：M3c-14 02-技术方案 §三/§四/§五。
// 职责：菜单打开瞬间把「分类结果 + 实体命中 + 推荐命令 id」算成一份快照，
// 随 EditorCommandContext 冻结（C8），供菜单树按组插入推荐项。
// 开关：semantic 关 → 不分类；entities 关 → 不消费实体；两者都关 → 返回 undefined（现状）。

/** 实体动作的置信度门槛（02 §5.2：<0.7 不展示动作） */
export const ENTITY_CONFIDENCE_THRESHOLD = 0.7;

/** 单次菜单最多消费的实体候选数（同名多条按身份排序后取前 3，避免菜单膨胀） */
export const MAX_ENTITY_CANDIDATES = 3;

/** 四个切片的开关快照（只读，避免菜单存活期间变化） */
export interface SelectionFlags {
  semantic: boolean;
  entities: boolean;
  granularity?: boolean;
  discover?: boolean;
}

export interface BuildSelectionMetadataInput {
  /** 打开瞬间的快照文本（captureSnapshot 口径，块以 '\n' 分隔） */
  text: string;
  flags: SelectionFlags;
  /**
   * 实体命中（已由 entity-index 完成阈值过滤/纠正/排序）。
   * 未接入索引时缺省为空数组（`selection.entities` 开着也不会产生角色/知识动作）。
   */
  entityMatches?: readonly EntityMatch[];
}

/** 实体动作命令集合（语义映射命中人名/设定时也要按实体门槛二次过滤） */
const ENTITY_ACTION_IDS: ReadonlySet<CommandId> = new Set<CommandId>([
  'character.openCard',
  'character.relations',
  'character.notThis',
  'knowledge.lookup',
  'knowledge.useInGeneration',
]);

/**
 * 实体类型 → 推荐命令（02 §4.1：人名 → 角色组；设定词 → 知识组）。
 * 同名多候选时把第二条换成「不是这个角色」纠正入口（设计 §三.1，SEL-06）；
 * 单候选时给「查关系」。每组仍是 2 条，不挤占主组。
 */
function entityRecommendations(entities: readonly EntityMatch[]): CommandId[] {
  const out: CommandId[] = [];
  const characters = entities.filter((entity) => entity.kind === 'character');
  if (characters.length > 0) {
    const topName = characters[0]?.name;
    const sameName = characters.filter((entity) => entity.name === topName).length;
    out.push('character.openCard', sameName > 1 ? 'character.notThis' : 'character.relations');
  }
  if (entities.some((entity) => entity.kind === 'setting')) {
    out.push('knowledge.lookup', 'knowledge.useInGeneration');
  }
  return out;
}

/**
 * 构建选区元数据：
 * - `selection.semantic` 关闭时不分类，`kind` 为 null、无语义推荐；
 * - `selection.entities` 关闭时不消费实体（`entities` 为空、无实体动作）；
 * - 两者都关闭返回 undefined，菜单与 M-Ed-1/2 现状一致（SEL-04）；
 * - 选区超过 5,000 字跳过分类（SEL-03），但实体匹配结果仍可用于动作。
 */
export function buildSelectionMetadata(input: BuildSelectionMetadataInput): SelectionMetadata | undefined {
  const { flags, entityMatches = [] } = input;
  if (!flags.semantic && !flags.entities) return undefined;

  // 实体命中 → 分类信号（只取达到分类门槛的，避免低置信实体带偏类型）
  const entityHits: EntityHitSignal[] = flags.entities
    ? entityMatches
        .filter((entity) => entity.confidence >= SELECTION_CONFIDENCE_THRESHOLD)
        .map((entity) => ({ kind: entity.kind, id: entity.id, confidence: entity.confidence }))
    : [];

  const classification = flags.semantic
    ? classifySelectionText({ text: input.text, entityHits })
    : { kind: null as SelectionKind | null, confidence: 0 };

  // 达到 0.7 门槛的实体才产生动作（02 §5.2）；不足时语义分类仍可命中人名/设定，但不给动作
  const usableEntities = flags.entities
    ? entityMatches.filter((entity) => entity.confidence >= ENTITY_CONFIDENCE_THRESHOLD).slice(0, MAX_ENTITY_CANDIDATES)
    : [];
  const entityActions = entityRecommendations(usableEntities);

  // 推荐集合：语义类型映射 + 实体动作，按 id 去重（保留首次出现顺序）
  const recommended: CommandId[] = [];
  const push = (ids: readonly CommandId[]): void => {
    for (const id of ids) if (!recommended.includes(id)) recommended.push(id);
  };
  if (flags.semantic) {
    // 实体动作必须同时满足 0.7 门槛，避免低置信实体借语义分类插项
    push(recommendationsForKind(classification.kind).filter((id) => !ENTITY_ACTION_IDS.has(id) || entityActions.includes(id)));
  }
  push(entityActions);

  return {
    kind: classification.kind,
    confidence: classification.confidence,
    entities: usableEntities,
    recommendations: recommended,
  };
}

/** 分区置信度分桶（埋点 `selection_kind` 用，不上传正文；02 §九） */
export function confidenceBucket(confidence: number): 'low' | 'mid' | 'high' {
  if (confidence >= 0.85) return 'high';
  if (confidence >= 0.75) return 'mid';
  return 'low';
}

/** 大选区判定（SEL-03：>5,000 字跳过分类） */
export function isOversizeSelection(text: string): boolean {
  return text.length > MAX_CLASSIFY_CHARS;
}
