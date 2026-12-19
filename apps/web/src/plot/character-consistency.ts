import type { Node } from 'prosemirror-model';
import type { Character, CharacterStatus, ConsistencyFinding } from '@storyforge/contracts';
import {
  CHARACTER_CONSISTENCY_RULES,
  CHARACTER_RULE_LABEL,
  CHARACTER_RULE_SEVERITY,
  collectTextBlocks,
  runCharacterRules,
  type CharacterConsistencyRuleCode,
  type CharacterRuleFinding,
  type ConsistencyTextBlock
} from '@storyforge/editor-schema';
import { buildCharacterNameIndex } from '../character/character-name-index';

// ───────────────────────────── W2 · 5c 角色称呼一致性规则 ─────────────────────────────
// 真源：产品方案 §六；契约口径：[W1–W4 后端缺口契约口径方案](../docs 内) v1.0 §二–§四。
// 规则本体在 @storyforge/editor-schema 的 `runCharacterRules`（web/api 同一份口径）。
// 本文件是前端适配层，承担三件事：
//   1. 服务端结果映射（`mapServerFindings`）：ConsistencyFinding → CharacterFinding，带稳定指纹与 suppressed；
//   2. 本地降级（`runCharacterConsistency`）：服务端角色规则未开启/不可用时仍可检查，结果标注 source='local'；
//   3. 精确跳转与忽略键：位置统一为「段落 pid + 段内偏移 + 长度」，忽略键去 offset（`characterIgnoreKey`）。
// 只读正文与角色名/别名/状态，不做 LLM 语义判断，不写正文、不改角色。

export type CharacterConsistencyRule = CharacterConsistencyRuleCode;

export type CharacterFindingSeverity = 'P1' | 'P2';

export type CharacterRuleMeta = (typeof CHARACTER_CONSISTENCY_RULES)[number];

export { CHARACTER_CONSISTENCY_RULES, CHARACTER_RULE_LABEL, CHARACTER_RULE_SEVERITY };

/** 结果来源：server = 服务端一致性中心（默认）；local = 服务端规则未开启/不可用时的本地兜底 */
export type CharacterFindingSource = 'server' | 'local';

export interface CharacterCandidate {
  id: string;
  name: string;
  status: CharacterStatus;
}

export interface CharacterFinding {
  id: string;
  rule_code: CharacterConsistencyRule;
  severity: CharacterFindingSeverity;
  chapter_id: string;
  chapter_title?: string;
  paragraph_pid: string | null;
  /** 段内字符偏移；服务端旧数据可能为空定位 */
  offset: number;
  length: number;
  match: string;
  before: string;
  after: string;
  prefix_ellipsis: boolean;
  suffix_ellipsis: boolean;
  message: string;
  suggestion: string;
  character_id: string | null;
  character_name?: string;
  /** 同名歧义候选 */
  candidates?: CharacterCandidate[];
  /** 「统一为规范名」预填（服务端结果按需从正文补全，缺定位时为空） */
  replace?: { query: string; replacement: string };
  /** 称呼混用的切换次数 */
  transition_count?: number;
  /** 未登记称呼出现次数 */
  occurrence_count?: number;
  /** 结果来源（§3 来源标注） */
  source: CharacterFindingSource;
  /** 服务端稳定指纹（去 offset），忽略 PUT/DELETE 与跨端抑制使用；本地兜底无 */
  fingerprint?: string;
  /** 服务端命中作品级忽略状态（跨 run 抑制） */
  suppressed?: boolean;
  /** 服务端 run id（历史与重查用） */
  run_id?: string;
}

export interface CharacterCheckOptions {
  rules?: readonly CharacterConsistencyRule[];
  /** 未登记称呼候选上限，避免长文误报刷屏 */
  maxUnregistered?: number;
  chapterTitle?: string;
}

export interface CharacterCheckResult {
  findings: CharacterFinding[];
  by_rule: Record<CharacterConsistencyRule, number>;
  total: number;
  duration_ms: number;
  /** 本次结果来源；服务端失败时会带 fallback_reason */
  source: CharacterFindingSource;
  fallback_reason?: string;
  run_id?: string;
}

/**
 * 忽略键（§4.1 键口径 1）：rule + chapter + paragraph_pid + match，**不含 offset**。
 * 前面增删字不会让忽略失效；同段不同错字互不连坐，同词换段仍会重新上报。
 * 无段落的旧数据退化为词级键（rule + chapter + match）。
 */
export function characterIgnoreKey(finding: Pick<CharacterFinding, 'rule_code' | 'chapter_id' | 'paragraph_pid' | 'match'>): string {
  const match = finding.match.toLocaleLowerCase();
  return finding.paragraph_pid
    ? `${finding.rule_code}|${finding.chapter_id}|${finding.paragraph_pid}|${match}`
    : `${finding.rule_code}|${finding.chapter_id}|${match}`;
}

/** 旧版本地忽略键（含 offset，历史数据兼容用；新写入不再使用） */
export function legacyCharacterIgnoreKey(finding: CharacterFinding): string {
  return finding.id;
}

/** 共享 finding → 前端 finding：补充本地幂等键与来源（本地兜底路径） */
function toCharacterFinding(finding: CharacterRuleFinding, chapterId: string, chapterTitle?: string): CharacterFinding {
  return {
    ...finding,
    id: `${finding.rule_code}:${finding.character_id ?? finding.match}:${finding.paragraph_pid ?? 'no-pid'}:${finding.offset}`,
    chapter_id: chapterId,
    source: 'local',
    ...(chapterTitle ? { chapter_title: chapterTitle } : {})
  };
}

/** 运行四条角色称呼规则（纯函数，规则本体双端共用；此处只做章节映射与统计） */
export function runCharacterConsistency(
  doc: Node,
  characters: readonly Character[],
  chapterId: string,
  options: CharacterCheckOptions = {}
): CharacterCheckResult {
  const startedAt = Date.now();
  const shared = runCharacterRules(collectTextBlocks(doc), characters, {
    ...(options.rules ? { rules: options.rules } : {}),
    ...(options.maxUnregistered !== undefined ? { maxUnregistered: options.maxUnregistered } : {})
  });
  const findings = shared.map((finding) =>
    toCharacterFinding(finding, chapterId, options.chapterTitle)
  );
  const byRule = countCharacterFindings(findings);
  return {
    findings,
    by_rule: byRule,
    total: findings.length,
    duration_ms: Date.now() - startedAt,
    source: 'local'
  };
}

/** 按规则统计（服务端与本地结果共用同一口径） */
export function countCharacterFindings(
  findings: readonly CharacterFinding[]
): Record<CharacterConsistencyRule, number> {
  return Object.fromEntries(
    CHARACTER_CONSISTENCY_RULES.map((rule) => [rule.code, findings.filter((finding) => finding.rule_code === rule.code).length])
  ) as Record<CharacterConsistencyRule, number>;
}

function isCharacterRule(code: string): code is CharacterConsistencyRule {
  return (CHARACTER_CONSISTENCY_RULES as readonly { code: string }[]).some((rule) => rule.code === code);
}

function normalizeSeverity(severity: string): CharacterFindingSeverity {
  return severity === 'P2' ? 'P2' : 'P1';
}

function chapterTitleOf(chapterId: string, titles?: ReadonlyMap<string, string>): string | undefined {
  return titles?.get(chapterId);
}

/**
 * 服务端 finding → 前端 finding（§二 #1/#2）。
 * 只接收四条角色称呼规则；定位字段缺失（旧 run / 非正文规则）时按空定位处理，跳转退化为章首。
 */
export function mapServerFindings(
  rows: readonly ConsistencyFinding[],
  options: { chapterTitles?: ReadonlyMap<string, string> } = {}
): CharacterFinding[] {
  const findings: CharacterFinding[] = [];
  for (const row of rows) {
    if (!isCharacterRule(row.rule_code)) continue;
    const chapterId = row.chapter_id ?? '';
    const title = chapterTitleOf(chapterId, options.chapterTitles);
    findings.push({
      id: row.id,
      rule_code: row.rule_code,
      severity: normalizeSeverity(row.severity),
      chapter_id: chapterId,
      ...(title ? { chapter_title: title } : {}),
      paragraph_pid: row.paragraph_pid,
      offset: row.offset ?? 0,
      length: row.length ?? 0,
      match: '',
      before: '',
      after: '',
      prefix_ellipsis: false,
      suffix_ellipsis: false,
      message: row.message,
      suggestion: row.suggestion,
      character_id: row.entity_id,
      source: 'server',
      fingerprint: row.fingerprint,
      suppressed: row.suppressed,
      run_id: row.run_id
    });
  }
  return sortFindings(findings);
}

/** 服务端结果按 P1 → P2、章序、段内偏移排序（与本地规则同一口径） */
export function sortFindings(findings: readonly CharacterFinding[]): CharacterFinding[] {
  return [...findings].sort((left, right) => {
    if (left.severity !== right.severity) return left.severity === 'P1' ? -1 : 1;
    if (left.chapter_id !== right.chapter_id) return left.chapter_id.localeCompare(right.chapter_id);
    return left.offset - right.offset;
  });
}

/**
 * 用正文补全服务端结果的摘录与「统一为规范名」预填（服务端契约不返回 match/replace）。
 * 只在能拿到当前章正文时调用（章内检查）；无 pid / 偏移越界时保持原样（空定位兜底）。
 */
export function enrichFindingsWithDocument(
  findings: readonly CharacterFinding[],
  doc: Node,
  characters: readonly Character[]
): CharacterFinding[] {
  const blocks = collectTextBlocks(doc);
  if (blocks.length === 0) return [...findings];
  const byPid = new Map<string, ConsistencyTextBlock>();
  for (const block of blocks) if (block.pid) byPid.set(block.pid, block);
  const canonical = new Map(characters.map((character) => [character.id, character.name]));
  return findings.map((finding) => enrichOne(finding, byPid, canonical));
}

function enrichOne(
  finding: CharacterFinding,
  byPid: ReadonlyMap<string, ConsistencyTextBlock>,
  canonical: ReadonlyMap<string, string>
): CharacterFinding {
  if (!finding.paragraph_pid) return finding;
  const block = byPid.get(finding.paragraph_pid);
  if (!block) return finding;
  const match = block.text.slice(finding.offset, finding.offset + finding.length);
  if (!match) return finding;
  const start = Math.max(0, finding.offset - 12);
  const end = Math.min(block.text.length, finding.offset + finding.length + 12);
  const replacement = finding.character_id ? canonical.get(finding.character_id) : undefined;
  return {
    ...finding,
    match,
    before: block.text.slice(start, finding.offset),
    after: block.text.slice(finding.offset + finding.length, end),
    prefix_ellipsis: start > 0,
    suffix_ellipsis: end < block.text.length,
    ...(replacement ? { replace: { query: match, replacement } } : {})
  };
}

/** 按角色名/别名构建索引（5c 与 6c 共用，不引入额外接口） */
export const buildCharacterNameIndexForHover = buildCharacterNameIndex;
