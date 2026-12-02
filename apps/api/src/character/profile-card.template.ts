import { createHash } from 'node:crypto';

// RA-1 T01：人设压缩卡模板与版本哈希（纯函数，不访问数据库）
// 设计见 docs/02-技术与架构/角色人设压缩卡技术方案.md §2–§3
// 约束：v1 确定性模板；同输入同 card_version；普通卡 ≤120、焦点卡 ≤200

export type ProfileCardVariant = 'normal' | 'focus';

export interface ProfileCardRelation {
  id: string;
  /** 关系称谓，例如「师徒」「宿敌」 */
  label: string;
  /** 对端显示名 */
  targetName: string;
  /** 数值越大越优先，缺省 0 */
  priority?: number;
}

export interface ProfileCardInput {
  name: string;
  identity: string | null;
  personality: string;
  currentState?: string | null;
  /** 当前状态的来源标识（成长事件 / 剧情锚点），参与版本哈希 */
  currentStateSource?: string | null;
  relations?: ProfileCardRelation[];
  speechStyle?: string | null;
  arcStage?: string | null;
}

export interface ProfileCardMeta {
  length: number;
  variant: ProfileCardVariant;
  templateVersion: string;
  truncated_fields: string[];
  relation_ids: string[];
  fields_used: string[];
}

export interface ProfileCardResult {
  content: string;
  cardVersion: string;
  meta: ProfileCardMeta;
}

export const PROFILE_CARD_TEMPLATE_VERSION = 'ra1-v1';
export const NORMAL_CARD_MAX_CHARS = 120;
export const FOCUS_CARD_MAX_CHARS = 200;
const NORMAL_RELATION_LIMIT = 2;
const FOCUS_RELATION_LIMIT = 3;

function charLength(value: string): number {
  return Array.from(value).length;
}

function truncateText(value: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  const chars = Array.from(value);
  if (chars.length <= maxChars) return value;
  if (maxChars === 1) return '…';
  return `${chars.slice(0, maxChars - 1).join('')}…`;
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? '').trim();
}

function selectRelations(
  relations: ProfileCardRelation[] | undefined,
  variant: ProfileCardVariant
): ProfileCardRelation[] {
  const limit = variant === 'focus' ? FOCUS_RELATION_LIMIT : NORMAL_RELATION_LIMIT;
  return [...(relations ?? [])]
    .map((relation) => ({
      ...relation,
      label: normalizeText(relation.label),
      targetName: normalizeText(relation.targetName)
    }))
    .filter((relation) => relation.label.length > 0 && relation.targetName.length > 0)
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.id.localeCompare(b.id))
    .slice(0, limit);
}

function profileHashPayload(input: ProfileCardInput): string {
  // 固定字段顺序，保证同输入同哈希；name 不参与 profile_overrides，但仍是卡片内容
  return JSON.stringify({
    name: normalizeText(input.name),
    identity: normalizeText(input.identity),
    personality: normalizeText(input.personality),
    currentState: normalizeText(input.currentState),
    currentStateSource: normalizeText(input.currentStateSource),
    speechStyle: normalizeText(input.speechStyle),
    arcStage: normalizeText(input.arcStage)
  });
}

function relationHashPayload(relations: ProfileCardRelation[]): string {
  return JSON.stringify(
    relations.map((relation) => ({
      id: relation.id,
      label: relation.label,
      targetName: relation.targetName
    }))
  );
}

interface Segment {
  field: string;
  text: string;
}

/**
 * 生成卡片。普通卡只保留名称、设定、状态、关系；焦点卡额外带语气与当前弧光。
 * 超长时按「弧光 → 语气 → 关系 → 状态 → 设定」从低优先级到高优先级移除，
 * 仍超长时截断名称；被移除或截断的字段写入 meta.truncated_fields。
 */
export function buildProfileCard(
  input: ProfileCardInput,
  variant: ProfileCardVariant = 'normal'
): ProfileCardResult {
  const rawName = normalizeText(input.name);
  if (!rawName) throw new Error('profile card requires name');

  const truncated: string[] = [];
  const name = truncateText(rawName, 60);
  if (name !== rawName) truncated.push('name');

  const rawIdentity = normalizeText(input.identity);
  const identityText = rawIdentity
    ? truncateText(rawIdentity, 80)
    : truncateText(normalizeText(input.personality), 40);
  if (rawIdentity && identityText !== rawIdentity) truncated.push('identity');

  const rawState = normalizeText(input.currentState);
  const currentState = truncateText(rawState, 40);
  if (currentState !== rawState) truncated.push('current_state');

  const relations = selectRelations(input.relations, variant);
  const speechStyle = variant === 'focus' ? truncateText(normalizeText(input.speechStyle), 30) : '';
  const arcStage = variant === 'focus' ? truncateText(normalizeText(input.arcStage), 30) : '';

  const optional: Segment[] = [];
  if (identityText) optional.push({ field: 'identity', text: identityText });
  if (currentState) optional.push({ field: 'current_state', text: `状态：${currentState}` });
  if (relations.length > 0) {
    const relationText = relations.map((relation) => `${relation.label}→${relation.targetName}`).join('、');
    const clampedRelationText = truncateText(relationText, 60);
    if (clampedRelationText !== relationText) truncated.push('relations');
    optional.push({ field: 'relations', text: `关系：${clampedRelationText}` });
  }
  if (speechStyle) optional.push({ field: 'speech_style', text: `语气：${speechStyle}` });
  if (arcStage) optional.push({ field: 'arc_stage', text: `弧光：${arcStage}` });

  const maxChars = variant === 'focus' ? FOCUS_CARD_MAX_CHARS : NORMAL_CARD_MAX_CHARS;
  // 保持优先级：名称 > 设定 > 状态 > 关系 > 语气 > 弧光
  const kept: Segment[] = [{ field: 'name', text: name }, ...optional];
  const removalOrder = ['arc_stage', 'speech_style', 'relations', 'current_state', 'identity'];

  let content = kept.map((segment) => segment.text).join('｜');
  for (const field of removalOrder) {
    if (charLength(content) <= maxChars) break;
    const index = kept.findIndex((segment) => segment.field === field);
    if (index < 0) continue;
    kept.splice(index, 1);
    if (!truncated.includes(field)) truncated.push(field);
    content = kept.map((segment) => segment.text).join('｜');
  }

  const nameIndex = kept.findIndex((segment) => segment.field === 'name');
  if (nameIndex >= 0 && charLength(content) > maxChars) {
    const nameSegment = kept[nameIndex]!;
    nameSegment.text = truncateText(nameSegment.text, Math.max(1, maxChars));
    if (!truncated.includes('name')) truncated.push('name');
    content = kept.map((segment) => segment.text).join('｜');
  }

  const length = charLength(content);
  const cardVersion = createHash('sha256')
    .update(
      [
        PROFILE_CARD_TEMPLATE_VERSION,
        variant,
        profileHashPayload(input),
        relationHashPayload(relations)
      ].join('|'),
      'utf8'
    )
    .digest('hex')
    .slice(0, 32);

  return {
    content,
    cardVersion,
    meta: {
      length,
      variant,
      templateVersion: PROFILE_CARD_TEMPLATE_VERSION,
      truncated_fields: truncated,
      relation_ids: relations.map((relation) => relation.id),
      fields_used: kept.map((segment) => segment.field)
    }
  };
}