// W25a F3 §2.10 一致性检查 —— 6 条确定性规则（纯函数，无 IO）。
// 口径（产品已确认）：
//   - foreshadow_overdue：逾期按全书跨卷最大章序，含空章与未发布章；
//   - relation_interval_overlap：「同类型」按 type_id 或标签任一相同即判定；
//   - anchor_invalid：锚点 invalid 且节点仍存在（节点删除时锚点已 CASCADE）；
//   - node_without_anchor：有 manual_detach 失效锚点的节点不报（作者有意解除）；
//   - chapter_empty：只读文档，图片节点算内容，装饰/锚点不计入；
//   - link_cycle：只有 linear 边参与环检测。
import { createHash } from 'node:crypto';

export interface RuleCandidate {
  rule_code: string;
  entity_type: string;
  /** 角色称呼规则可无对应角色（同名歧义 / 未登记称呼），故可空 */
  entity_id: string | null;
  chapter_id: string | null;
  message: string;
  suggestion: string;
  /** W1–W4 缺口 #2：段落定位；W25a 六条对象类规则不填（落库为 null） */
  paragraph_pid?: string | null;
  offset?: number | null;
  length?: number | null;
  /** W1–W4 缺口 #3：位置/词级规则自带的稳定指纹；缺省按实体对象指纹 */
  fingerprint?: string;
  jump: { tab: 'write' | 'plot'; chapter_id: string | null; node_id: string | null };
}

/** 同规则同对象的稳定指纹（sha256 hex，64 位） */
export function buildFingerprint(ruleCode: string, entityType: string, entityId: string): string {
  return createHash('sha256').update(`${ruleCode}:${entityType}:${entityId}`).digest('hex');
}

/**
 * 位置/词级指纹（契约口径方案 §四 4.1 键口径 1）：rule + chapter + paragraph_pid + match。
 * **不含 offset**：前面增删字不会让忽略失效；同段不同错字互不连坐，同词换段仍会重新上报。
 */
export function buildLocationFingerprint(
  ruleCode: string,
  chapterId: string | null,
  paragraphPid: string | null,
  match: string
): string {
  return createHash('sha256')
    .update(`${ruleCode}:${chapterId ?? ''}:${paragraphPid ?? ''}:${match}`)
    .digest('hex');
}

// ───────────────────────── foreshadow_overdue ─────────────────────────

export interface ForeshadowOverdueRow {
  id: string;
  title: string;
  status: string;
  expected_payoff_chapter_id: string | null;
}

export function findForeshadowOverdue(
  foreshadows: ForeshadowOverdueRow[],
  order: Map<string, number>
): RuleCandidate[] {
  const maxOrder = maxChapterOrder(order);
  if (maxOrder === null) return [];
  const out: RuleCandidate[] = [];
  for (const foreshadow of foreshadows) {
    if (foreshadow.status !== 'planted' && foreshadow.status !== 'reinforced') continue;
    const payoffOrder = foreshadow.expected_payoff_chapter_id
      ? order.get(foreshadow.expected_payoff_chapter_id)
      : undefined;
    if (payoffOrder === undefined || payoffOrder >= maxOrder) continue;
    const behind = maxOrder - payoffOrder;
    out.push({
      rule_code: 'foreshadow_overdue',
      entity_type: 'plot_foreshadow',
      entity_id: foreshadow.id,
      chapter_id: foreshadow.expected_payoff_chapter_id,
      message: `伏笔「${foreshadow.title}」计划回收章已过 ${behind} 章仍未回收`,
      suggestion: '补写回收章节，或把计划回收章改到后面',
      jump: { tab: 'plot', chapter_id: foreshadow.expected_payoff_chapter_id, node_id: null }
    });
  }
  return out;
}

function maxChapterOrder(order: Map<string, number>): number | null {
  let max: number | null = null;
  for (const value of order.values()) {
    if (max === null || value > max) max = value;
  }
  return max;
}

// ─────────────────────── relation_interval_overlap ───────────────────────

export interface RelationIntervalRow {
  id: string;
  source_id: string;
  target_id: string;
  type_id: string;
  tag: string;
  valid_from_position: number | null;
  valid_to_position: number | null;
  valid_from_chapter_id: string | null;
}

function intervalStart(row: RelationIntervalRow): number {
  return row.valid_from_position ?? Number.NEGATIVE_INFINITY;
}

function intervalEnd(row: RelationIntervalRow): number {
  return row.valid_to_position ?? Number.POSITIVE_INFINITY;
}

function sameRelationType(a: RelationIntervalRow, b: RelationIntervalRow): boolean {
  return a.type_id === b.type_id || a.tag === b.tag;
}

export function findRelationIntervalOverlap(relations: RelationIntervalRow[]): RuleCandidate[] {
  // 按角色对分组（无向），只在同对角色内比较
  const groups = new Map<string, RelationIntervalRow[]>();
  for (const relation of relations) {
    const pair = [relation.source_id, relation.target_id].sort().join(':');
    const list = groups.get(pair) ?? [];
    list.push(relation);
    groups.set(pair, list);
  }
  const out: RuleCandidate[] = [];
  const seen = new Set<string>();
  for (const list of groups.values()) {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i]!;
        const b = list[j]!;
        if (!sameRelationType(a, b)) continue;
        if (!(intervalStart(a) < intervalEnd(b) && intervalStart(b) < intervalEnd(a))) continue;
        // 指纹锚定较晚开始的一条（并列时取字典序较大 id），保证重复检查稳定
        const startA = intervalStart(a);
        const startB = intervalStart(b);
        const anchor = startA > startB ? a : startB > startA ? b : a.id > b.id ? a : b;
        const other = anchor === a ? b : a;
        if (seen.has(anchor.id)) continue;
        seen.add(anchor.id);
        out.push({
          rule_code: 'relation_interval_overlap',
          entity_type: 'character_relation',
          entity_id: anchor.id,
          chapter_id: anchor.valid_from_chapter_id,
          message: `关系「${anchor.tag}」与另一条同类型关系（${other.tag}）的生效区间重叠`,
          suggestion: '调整其中一条关系的生效起止章，避免同一时间段存在两种状态',
          jump: { tab: 'plot', chapter_id: anchor.valid_from_chapter_id, node_id: null }
        });
      }
    }
  }
  return out;
}

// ───────────────────────── anchor_invalid ─────────────────────────

export interface AnchorRow {
  id: string;
  node_id: string;
  chapter_id: string;
  status: string;
  invalid_reason: string | null;
}

export function findAnchorInvalid(
  anchors: AnchorRow[],
  nodeTitle: Map<string, string>
): RuleCandidate[] {
  const out: RuleCandidate[] = [];
  for (const anchor of anchors) {
    if (anchor.status !== 'invalid') continue;
    const title = nodeTitle.get(anchor.node_id) ?? anchor.node_id;
    const reason = anchor.invalid_reason === 'manual_detach' ? '已手工解除' : '段落已不存在';
    out.push({
      rule_code: 'anchor_invalid',
      entity_type: 'plot_anchor',
      entity_id: anchor.id,
      chapter_id: anchor.chapter_id,
      message: `节点「${title}」的正文锚点失效（${reason}）`,
      suggestion: '重挂到同章新段落，或确认解除关联',
      jump: { tab: 'plot', chapter_id: anchor.chapter_id, node_id: anchor.node_id }
    });
  }
  return out;
}

// ─────────────────────── node_without_anchor ───────────────────────

export interface NodeRow {
  id: string;
  title: string;
}

export function findNodeWithoutAnchor(
  nodes: NodeRow[],
  anchors: Array<Pick<AnchorRow, 'node_id' | 'status' | 'invalid_reason'>>
): RuleCandidate[] {
  const covered = new Set<string>();
  const detached = new Set<string>();
  for (const anchor of anchors) {
    // manual_detach 是作者有意解除，该节点不再报 node_without_anchor（产品口径 7）
    if (anchor.status === 'invalid' && anchor.invalid_reason === 'manual_detach') {
      detached.add(anchor.node_id);
      continue;
    }
    covered.add(anchor.node_id);
  }
  const out: RuleCandidate[] = [];
  for (const node of nodes) {
    if (covered.has(node.id) || detached.has(node.id)) continue;
    out.push({
      rule_code: 'node_without_anchor',
      entity_type: 'plot_node',
      entity_id: node.id,
      chapter_id: null,
      message: `节点「${node.title}」还没有关联正文段落`,
      suggestion: '把节点关联到正文段落，或标记为暂不落笔',
      jump: { tab: 'plot', chapter_id: null, node_id: node.id }
    });
  }
  return out;
}

// ───────────────────────── chapter_empty ─────────────────────────

const IMAGE_NODE_TYPES = new Set(['image', 'image_block', 'figure', 'attachment', 'gallery']);

/** 图片节点算内容（产品口径 8）；装饰与锚点不计入 */
function hasImageNode(node: unknown): boolean {
  if (node == null || typeof node !== 'object') return false;
  const record = node as Record<string, unknown>;
  const type = typeof record.type === 'string' ? record.type : '';
  if (IMAGE_NODE_TYPES.has(type)) return true;
  if (type === 'image') return true;
  const attrs = record.attrs && typeof record.attrs === 'object' ? (record.attrs as Record<string, unknown>) : {};
  if (typeof attrs.src === 'string' && attrs.src.trim().length > 0) return true;
  if (typeof attrs.url === 'string' && attrs.url.trim().length > 0) return true;
  const children = Array.isArray(record.content) ? record.content : [];
  return children.some((child) => hasImageNode(child));
}

function hasTextNode(node: unknown): boolean {
  if (node == null || typeof node !== 'object') return false;
  const record = node as Record<string, unknown>;
  if (record.type === 'text' && typeof record.text === 'string' && record.text.trim().length > 0) return true;
  const children = Array.isArray(record.content) ? record.content : [];
  return children.some((child) => hasTextNode(child));
}

/** 章节文档是否为空：既无文字也无图片 */
export function isChapterDocumentEmpty(document: unknown): boolean {
  return !hasTextNode(document) && !hasImageNode(document);
}

export interface ChapterRow {
  id: string;
  title: string;
  document: unknown;
}

export function findChapterEmpty(chapters: ChapterRow[]): RuleCandidate[] {
  const out: RuleCandidate[] = [];
  for (const chapter of chapters) {
    if (!isChapterDocumentEmpty(chapter.document)) continue;
    out.push({
      rule_code: 'chapter_empty',
      entity_type: 'chapter',
      entity_id: chapter.id,
      chapter_id: chapter.id,
      message: `章节「${chapter.title}」没有任何正文内容`,
      suggestion: '补充正文，或删除这个空章',
      jump: { tab: 'write', chapter_id: chapter.id, node_id: null }
    });
  }
  return out;
}

// ───────────────────────── link_cycle ─────────────────────────

export interface LinearLinkRow {
  tree_id: string;
  source_id: string;
  target_id: string;
}

export function findLinkCycle(links: LinearLinkRow[], nodeTitle: Map<string, string>): RuleCandidate[] {
  const byTree = new Map<string, LinearLinkRow[]>();
  for (const link of links) {
    const list = byTree.get(link.tree_id) ?? [];
    list.push(link);
    byTree.set(link.tree_id, list);
  }
  const out: RuleCandidate[] = [];
  for (const [treeId, treeLinks] of [...byTree.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const adjacency = new Map<string, string[]>();
    for (const link of treeLinks) {
      const list = adjacency.get(link.source_id) ?? [];
      list.push(link.target_id);
      adjacency.set(link.source_id, list);
    }
    const cycle = detectCycle(adjacency);
    if (!cycle) continue;
    const names = cycle.map((id) => nodeTitle.get(id) ?? id);
    out.push({
      rule_code: 'link_cycle',
      entity_type: 'plot_tree',
      entity_id: treeId,
      chapter_id: null,
      message: `线性关联成环：${names.join(' → ')}`,
      suggestion: '删除其中一条线性边，保留「先发生」的单向顺序',
      jump: { tab: 'plot', chapter_id: null, node_id: cycle[0] ?? null }
    });
  }
  return out;
}

/** DFS 找首个环（入栈顺序排序，保证结果稳定） */
function detectCycle(adjacency: Map<string, string[]>): string[] | null {
  const nodes = [...adjacency.keys()].sort();
  const state = new Map<string, number>(); // 0 未访问 / 1 在栈 / 2 完成
  const stack: string[] = [];

  const visit = (node: string): string[] | null => {
    state.set(node, 1);
    stack.push(node);
    const next = [...(adjacency.get(node) ?? [])].sort();
    for (const target of next) {
      const status = state.get(target) ?? 0;
      if (status === 1) {
        const start = stack.indexOf(target);
        return [...stack.slice(start), target];
      }
      if (status === 0) {
        const found = visit(target);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(node, 2);
    return null;
  };

  for (const node of nodes) {
    if ((state.get(node) ?? 0) !== 0) continue;
    const found = visit(node);
    if (found) return found;
  }
  return null;
}
