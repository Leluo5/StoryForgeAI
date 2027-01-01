// ============================================================================
// 角色版图 · 自动布局纯函数（卷 S4 M1 · D-8 只放宽到无头布局库）
// 与 character-graph.ts 同一族：输入「当前筛选后可见节点 + 既有边聚合的无向节点对」，
// 输出 Map<角色 id, {x, y}>。d3-force 仅作无头力导向计算：
//   - simulation.stop() + 固定次数 tick()：同步、无定时器、无随机源（d3-force 的
//     phyllotaxis 初始布局与各内置力均为确定性算法），同输入必得同输出；
//   - 不改输入：模拟用节点 / 连线是新建对象，输入数组与边对象不被触碰；
//   - 隐藏节点不参与：边两端任一不在 ids 内即忽略（与 groupCharacterRelations 的
//     「两端都可见」口径一致）；自环边忽略；
//   - 输出坐标四舍五入到 2 位小数，消除浮点尾差，便于断言与保存（PR-11 落卡时
//     仍会经 clampCharacterPosition 钳制）。
// 渲染与保存仍走 character-canvas / 既有布局保存路径（M2 接线，不在本文件）。
// ============================================================================

import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY
} from 'd3-force';
import type { SimulationLinkDatum, SimulationNodeDatum } from 'd3-force';
import { CHARACTER_CARD_HEIGHT, CHARACTER_CARD_WIDTH, CHARACTER_GAP } from './character-layout';

/** 无向节点对：与 CharacterEdgeGroup 的 source_id / target_id 同形（排序后的 min|max），直接兼容 */
export interface CharacterGraphLayoutPair {
  source_id: string;
  target_id: string;
}

/** d3 模拟节点：坐标由 forceSimulation 就地写入，id 用于连线解析 */
interface LayoutNode extends SimulationNodeDatum {
  id: string;
}

type LayoutLink = SimulationLinkDatum<LayoutNode>;

export interface CharacterGraphLayoutInput {
  /** 当前筛选后可见的角色 id；顺序稳定参与初始化，重复 id 以首次出现为准 */
  ids: readonly string[];
  /** 既有边聚合的无向节点对（两端都可见才参与；自环忽略） */
  edges: readonly CharacterGraphLayoutPair[];
  /** 力模拟迭代次数；缺省 120，负值按 0 处理 */
  ticks?: number | undefined;
  /** 可选画布宽高：提供时用 forceCenter 把整体质心拉到画布中心；缺省不做居中 */
  width?: number | undefined;
  height?: number | undefined;
}

export interface CharacterGraphLayoutPoint {
  x: number;
  y: number;
}

/** 力参数（与卡片 180×110 / 间距 40 对齐；M2 接线时如需微调只动这里） */
export const GRAPH_LAYOUT_TICKS = 120;
export const GRAPH_LAYOUT_LINK_DISTANCE = CHARACTER_CARD_WIDTH + CHARACTER_GAP;
export const GRAPH_LAYOUT_COLLIDE_RADIUS = Math.max(CHARACTER_CARD_WIDTH, CHARACTER_CARD_HEIGHT) / 2;
export const GRAPH_LAYOUT_CHARGE_STRENGTH = -600;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * 计算可见节点的力导向布局。纯函数：同输入同输出；不改输入；孤立节点也有一条输出。
 * 输出 Map 恰好包含去重后的全部输入 id，不多不少。
 */
export function computeCharacterGraphLayout(input: CharacterGraphLayoutInput): Map<string, CharacterGraphLayoutPoint> {
  const { ids, edges } = input;
  const ticks = Math.max(0, input.ticks ?? GRAPH_LAYOUT_TICKS);
  const width = input.width;
  const height = input.height;

  // 去重保序：首次出现为准；simNodes 是新建对象，输入不被触碰
  const known = new Set<string>();
  const simNodes: LayoutNode[] = [];
  for (const id of ids) {
    if (known.has(id)) continue;
    known.add(id);
    simNodes.push({ id });
  }

  // 只保留两端都可见且非自环的边；连线以字符串 id 引用节点（forceLink 的 .id 访问器解析），
  // d3 在初始化时把 source / target 就地改写为节点对象——因此连线也是新建对象
  const simLinks: LayoutLink[] = [];
  for (const pair of edges) {
    if (!known.has(pair.source_id) || !known.has(pair.target_id)) continue;
    if (pair.source_id === pair.target_id) continue;
    simLinks.push({ source: pair.source_id, target: pair.target_id });
  }

  const simulation = forceSimulation(simNodes)
    .force(
      'link',
      forceLink<LayoutNode, LayoutLink>(simLinks)
        .id((node) => node.id)
        .distance(GRAPH_LAYOUT_LINK_DISTANCE)
        .strength(1)
    )
    .force('charge', forceManyBody().strength(GRAPH_LAYOUT_CHARGE_STRENGTH))
    .force('collide', forceCollide(GRAPH_LAYOUT_COLLIDE_RADIUS))
    .force('x', forceX(width === undefined ? 0 : width / 2))
    .force('y', forceY(height === undefined ? 0 : height / 2))
    .stop();

  if (width !== undefined && height !== undefined) {
    simulation.force('center', forceCenter(width / 2, height / 2));
  }

  for (let index = 0; index < ticks; index += 1) {
    simulation.tick();
  }

  const positions = new Map<string, CharacterGraphLayoutPoint>();
  for (const node of simNodes) {
    positions.set(node.id, { x: round2(node.x ?? 0), y: round2(node.y ?? 0) });
  }
  return positions;
}
