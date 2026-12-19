import type { Node } from 'prosemirror-model';
import type { Character, CharacterStatus } from '@storyforge/contracts';
import {
  CHARACTER_CONSISTENCY_RULES,
  CHARACTER_RULE_LABEL,
  CHARACTER_RULE_SEVERITY,
  collectTextBlocks,
  runCharacterRules,
  type CharacterConsistencyRuleCode,
  type CharacterRuleFinding
} from '@storyforge/editor-schema';
import { buildCharacterNameIndex } from '../character/character-name-index';

// ───────────────────────────── W2 · 5c 角色称呼一致性规则 ─────────────────────────────
// 真源：产品方案 §六。规则本体已抽到 @storyforge/editor-schema 的
// `runCharacterRules`（W1–W4 缺口 #1，web/api 同一份口径），本文件只做前端适配：
//   - 保留 CharacterFinding 结构（含章节、摘录、预填替换、分组统计）；
//   - 保留本地降级能力：`editor.consistencyChapter` 关闭时仍走纯前端计算，不依赖服务端。
// 只读正文与角色名/别名/状态，不做 LLM 语义判断，不写正文、不改角色。
// 位置统一记录为「段落 pid + 段内字符偏移 + 命中长度」，便于精确跳转与失效降级。

export type CharacterConsistencyRule = CharacterConsistencyRuleCode;

export type CharacterFindingSeverity = 'P1' | 'P2';

export type CharacterRuleMeta = (typeof CHARACTER_CONSISTENCY_RULES)[number];

export { CHARACTER_CONSISTENCY_RULES, CHARACTER_RULE_LABEL, CHARACTER_RULE_SEVERITY };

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
  /** 段内字符偏移 */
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
  /** 「统一为规范名」预填 */
  replace?: { query: string; replacement: string };
  /** 称呼混用的切换次数 */
  transition_count?: number;
  /** 未登记称呼出现次数 */
  occurrence_count?: number;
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
}

/** 共享 finding → 前端 finding：补充本地幂等键（含 offset，本地忽略按位置去重） */
function toCharacterFinding(finding: CharacterRuleFinding, chapterId: string, chapterTitle?: string): CharacterFinding {
  return {
    ...finding,
    id: `${finding.rule_code}:${finding.character_id ?? finding.match}:${finding.paragraph_pid ?? 'no-pid'}:${finding.offset}`,
    chapter_id: chapterId,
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
  const byRule = Object.fromEntries(
    CHARACTER_CONSISTENCY_RULES.map((rule) => [rule.code, findings.filter((finding) => finding.rule_code === rule.code).length])
  ) as Record<CharacterConsistencyRule, number>;
  return { findings, by_rule: byRule, total: findings.length, duration_ms: Date.now() - startedAt };
}

/** 按角色名/别名构建索引（5c 与 6c 共用，不引入额外接口） */
export const buildCharacterNameIndexForHover = buildCharacterNameIndex;
