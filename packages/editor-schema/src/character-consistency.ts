import type { CharacterStatus } from '@storyforge/contracts';
import type { Node } from 'prosemirror-model';

// W2 · 5c 角色称呼一致性规则 —— web / api 共用的纯函数模块（契约口径方案 v1.0 §二 实施项 3）。
// 真源：产品方案 §六。只读正文与角色名/别名/状态，不做 LLM 语义判断，不写正文、不改角色。
// 位置统一记录为「段落 pid + 段内字符偏移 + 命中长度」，与契约 ConsistencyFinding 的
// paragraph_pid / offset / length 一一对应（#2）。
// 输入刻意保持为「已抽好的段落文本 + 角色词条」，不绑定 ProseMirror Node：
//   - web 用 collectTextBlocks(doc) 直接跑本地降级实现；
//   - api 用 parseDocument(chapters.document) 后复用同一份规则，保证双端口径一致。

export type CharacterConsistencyRuleCode =
  | 'character_alias_mixed'
  | 'character_archived_appearance'
  | 'character_alias_ambiguous'
  | 'character_alias_unregistered';

export type CharacterFindingSeverity = 'P1' | 'P2';

export interface CharacterRuleMeta {
  code: CharacterConsistencyRuleCode;
  label: string;
  severity: CharacterFindingSeverity;
  /** 默认是否参与检查（「疑似未登记称呼」默认关，§6.3） */
  defaultOn: boolean;
}

export const CHARACTER_CONSISTENCY_RULES: readonly CharacterRuleMeta[] = [
  { code: 'character_alias_mixed', label: '称呼混用', severity: 'P2', defaultOn: true },
  { code: 'character_archived_appearance', label: '归档角色出场', severity: 'P1', defaultOn: true },
  { code: 'character_alias_ambiguous', label: '同名歧义', severity: 'P1', defaultOn: true },
  { code: 'character_alias_unregistered', label: '疑似未登记称呼', severity: 'P2', defaultOn: false }
];

export const CHARACTER_RULE_LABEL: Record<CharacterConsistencyRuleCode, string> = Object.fromEntries(
  CHARACTER_CONSISTENCY_RULES.map((rule) => [rule.code, rule.label])
) as Record<CharacterConsistencyRuleCode, string>;

export const CHARACTER_RULE_SEVERITY: Record<CharacterConsistencyRuleCode, CharacterFindingSeverity> =
  Object.fromEntries(
    CHARACTER_CONSISTENCY_RULES.map((rule) => [rule.code, rule.severity])
  ) as Record<CharacterConsistencyRuleCode, CharacterFindingSeverity>;

/** 规则所需的最小角色信息（web 传 Character，api 传 characters + character_aliases 投影） */
export interface CharacterTermSource {
  id: string;
  name: string;
  aliases: readonly string[];
  status: CharacterStatus;
}

/** 已抽取的段落文本：pid 为空时前端按段落序号回退，服务端仅记录 null */
export interface ConsistencyTextBlock {
  pid: string | null;
  text: string;
}

export interface CharacterRuleCandidate {
  id: string;
  name: string;
  status: CharacterStatus;
}

export interface CharacterRuleFinding {
  rule_code: CharacterConsistencyRuleCode;
  severity: CharacterFindingSeverity;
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
  candidates?: CharacterRuleCandidate[];
  /** 「统一为规范名」预填 */
  replace?: { query: string; replacement: string };
  /** 称呼混用的切换次数 */
  transition_count?: number;
  /** 未登记称呼出现次数 */
  occurrence_count?: number;
}

export interface CharacterRuleOptions {
  rules?: readonly CharacterConsistencyRuleCode[];
  /** 未登记称呼候选上限，避免长文误报刷屏 */
  maxUnregistered?: number;
}

interface IndexedTerm {
  character: CharacterTermSource;
  kind: 'name' | 'alias';
  term: string;
}

interface TextBlock {
  pid: string | null;
  text: string;
  lower: string;
}

interface TermOccurrence {
  character: CharacterTermSource;
  kind: 'name' | 'alias';
  term: string;
  blockIndex: number;
  offset: number;
  length: number;
}

/** 内部排序用：保留段落序号，避免按 pid 字典序打乱阅读顺序 */
interface BuiltFinding {
  finding: CharacterRuleFinding;
  blockIndex: number;
}

/** 抽取顶层段落/标题的纯文本与 pid（图片等非文本块不参与称呼匹配） */
export function collectTextBlocks(doc: Node): ConsistencyTextBlock[] {
  const blocks: ConsistencyTextBlock[] = [];
  doc.descendants((node) => {
    if (!node.isTextblock) return true;
    if (node.type.name !== 'paragraph' && node.type.name !== 'heading') return false;
    blocks.push({
      pid: typeof node.attrs.pid === 'string' ? (node.attrs.pid as string) : null,
      text: node.textContent
    });
    return false;
  });
  return blocks;
}

function toTextBlocks(blocks: readonly ConsistencyTextBlock[]): TextBlock[] {
  return blocks.map((block) => ({
    pid: block.pid,
    text: block.text,
    lower: block.text.toLocaleLowerCase()
  }));
}

function findIndexes(haystack: string, needle: string): number[] {
  if (!needle) return [];
  const result: number[] = [];
  let index = haystack.indexOf(needle);
  while (index >= 0) {
    result.push(index);
    index = haystack.indexOf(needle, index + Math.max(1, needle.length));
  }
  return result;
}

function isActive(character: CharacterTermSource): boolean {
  return character.status === 'active';
}

function indexCharacters(characters: readonly CharacterTermSource[]): {
  terms: Map<string, IndexedTerm[]>;
  registeredLower: Set<string>;
  aliases: Map<string, { term: string; owners: CharacterTermSource[] }>;
} {
  const terms = new Map<string, IndexedTerm[]>();
  const registeredLower = new Set<string>();
  const aliases = new Map<string, { term: string; owners: CharacterTermSource[] }>();
  const addTerm = (key: string, value: IndexedTerm): void => {
    const list = terms.get(key) ?? [];
    list.push(value);
    terms.set(key, list);
    registeredLower.add(key);
  };
  for (const character of characters) {
    addTerm(character.name.toLocaleLowerCase(), { character, kind: 'name', term: character.name });
    for (const alias of character.aliases) {
      const key = alias.toLocaleLowerCase();
      addTerm(key, { character, kind: 'alias', term: alias });
      const entry = aliases.get(key) ?? { term: alias, owners: [] };
      if (isActive(character) && !entry.owners.some((owner) => owner.id === character.id)) {
        entry.owners.push(character);
      }
      aliases.set(key, entry);
    }
  }
  return { terms, registeredLower, aliases };
}

function collectOccurrences(blocks: TextBlock[], terms: Map<string, IndexedTerm[]>): TermOccurrence[] {
  const occurrences: TermOccurrence[] = [];
  blocks.forEach((block, blockIndex) => {
    for (const [key, owners] of terms) {
      const indexes = findIndexes(block.lower, key);
      for (const offset of indexes) {
        for (const owner of owners) {
          occurrences.push({
            character: owner.character,
            kind: owner.kind,
            term: owner.term,
            blockIndex,
            offset,
            length: key.length
          });
        }
      }
    }
  });
  return occurrences.sort((left, right) => (left.blockIndex - right.blockIndex) || (left.offset - right.offset));
}

function excerptOf(
  block: TextBlock,
  offset: number,
  length: number
): Pick<CharacterRuleFinding, 'before' | 'after' | 'prefix_ellipsis' | 'suffix_ellipsis'> {
  const start = Math.max(0, offset - 12);
  const end = Math.min(block.text.length, offset + length + 12);
  return {
    before: block.text.slice(start, offset),
    after: block.text.slice(offset + length, end),
    prefix_ellipsis: start > 0,
    suffix_ellipsis: end < block.text.length
  };
}

function makeFinding(input: {
  rule: CharacterConsistencyRuleCode;
  block: TextBlock;
  offset: number;
  length: number;
  match: string;
  message: string;
  suggestion: string;
  characterId: string | null;
  characterName?: string;
  candidates?: CharacterRuleCandidate[];
  replace?: { query: string; replacement: string };
  transitionCount?: number;
  occurrenceCount?: number;
}): CharacterRuleFinding {
  const meta = CHARACTER_CONSISTENCY_RULES.find((rule) => rule.code === input.rule)!;
  const excerpt = excerptOf(input.block, input.offset, input.length);
  return {
    rule_code: input.rule,
    severity: meta.severity,
    paragraph_pid: input.block.pid,
    offset: input.offset,
    length: input.length,
    match: input.match,
    ...excerpt,
    message: input.message,
    suggestion: input.suggestion,
    character_id: input.characterId,
    ...(input.characterName ? { character_name: input.characterName } : {}),
    ...(input.candidates ? { candidates: input.candidates } : {}),
    ...(input.replace ? { replace: input.replace } : {}),
    ...(input.transitionCount !== undefined ? { transition_count: input.transitionCount } : {}),
    ...(input.occurrenceCount !== undefined ? { occurrence_count: input.occurrenceCount } : {})
  };
}

function buildMixedFindings(
  blocks: TextBlock[],
  occurrences: TermOccurrence[]
): BuiltFinding[] {
  const findings: BuiltFinding[] = [];
  const byCharacter = new Map<string, TermOccurrence[]>();
  for (const occurrence of occurrences) {
    const list = byCharacter.get(occurrence.character.id) ?? [];
    list.push(occurrence);
    byCharacter.set(occurrence.character.id, list);
  }
  for (const [characterId, list] of byCharacter) {
    const nameEvents = list.filter((item) => item.kind === 'name').length;
    const aliasEvents = list.filter((item) => item.kind === 'alias').length;
    if (nameEvents === 0 || aliasEvents === 0) continue;
    let transitions = 0;
    for (let index = 1; index < list.length; index += 1) {
      if (list[index]!.kind !== list[index - 1]!.kind) transitions += 1;
    }
    if (transitions < 2) continue;
    const firstAlias = list.find((item) => item.kind === 'alias')!;
    const character = firstAlias.character;
    const block = blocks[firstAlias.blockIndex]!;
    findings.push({
      blockIndex: firstAlias.blockIndex,
      finding: makeFinding({
        rule: 'character_alias_mixed',
        block,
        offset: firstAlias.offset,
        length: firstAlias.length,
        match: firstAlias.term,
        message: `「${character.name}」在本章同时使用规范名与别名「${firstAlias.term}」（切换 ${transitions} 次）`,
        suggestion: '统一为规范名，或在确认无误后忽略',
        characterId,
        characterName: character.name,
        replace: { query: firstAlias.term, replacement: character.name },
        transitionCount: transitions
      })
    });
  }
  return findings;
}

function buildArchivedFindings(
  blocks: TextBlock[],
  occurrences: TermOccurrence[]
): BuiltFinding[] {
  const findings: BuiltFinding[] = [];
  const seen = new Set<string>();
  for (const occurrence of occurrences) {
    if (isActive(occurrence.character) || seen.has(occurrence.character.id)) continue;
    seen.add(occurrence.character.id);
    const state = occurrence.character.status === 'merged' ? '已合并' : '已归档';
    findings.push({
      blockIndex: occurrence.blockIndex,
      finding: makeFinding({
        rule: 'character_archived_appearance',
        block: blocks[occurrence.blockIndex]!,
        offset: occurrence.offset,
        length: occurrence.length,
        match: occurrence.term,
        message: `${state}角色「${occurrence.character.name}」在本章出场（${occurrence.term}）`,
        suggestion: '查看角色档案，确认是否为有意出场',
        characterId: occurrence.character.id,
        characterName: occurrence.character.name
      })
    });
  }
  return findings;
}

function buildAmbiguousFindings(
  blocks: TextBlock[],
  aliases: Map<string, { term: string; owners: CharacterTermSource[] }>
): BuiltFinding[] {
  const findings: BuiltFinding[] = [];
  for (const [key, entry] of aliases) {
    if (entry.owners.length < 2) continue;
    for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
      const indexes = findIndexes(blocks[blockIndex]!.lower, key);
      if (indexes.length === 0) continue;
      const offset = indexes[0]!;
      const names = entry.owners.map((owner) => owner.name).join('、');
      findings.push({
        blockIndex,
        finding: makeFinding({
          rule: 'character_alias_ambiguous',
          block: blocks[blockIndex]!,
          offset,
          length: key.length,
          match: entry.term,
          message: `别名「${entry.term}」同时绑定 ${entry.owners.length} 个角色：${names}`,
          suggestion: '选择所指角色，或在角色档案中调整别名',
          characterId: null,
          candidates: entry.owners.map((owner) => ({ id: owner.id, name: owner.name, status: owner.status }))
        })
      });
      break;
    }
  }
  return findings;
}

function levenshteinOne(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 1) return false;
  if (left === right) return false;
  let index = 0;
  while (index < Math.min(left.length, right.length) && left[index] === right[index]) index += 1;
  if (left.length === right.length) {
    return left.slice(index + 1) === right.slice(index + 1);
  }
  if (left.length > right.length) return left.slice(index + 1) === right.slice(index);
  return left.slice(index) === right.slice(index + 1);
}

function buildUnregisteredFindings(
  blocks: TextBlock[],
  characters: readonly CharacterTermSource[],
  registeredLower: Set<string>,
  max: number
): BuiltFinding[] {
  const maxRegisteredLength = Math.max(2, ...[...registeredLower].map((term) => term.length));
  const counts = new Map<string, { count: number; blockIndex: number; offset: number; term: string }>();
  blocks.forEach((block, blockIndex) => {
    const runs = block.text.match(/[\u3400-\u9fff]{2,}/g) ?? [];
    let cursor = 0;
    for (const run of runs) {
      const base = block.text.indexOf(run, cursor);
      cursor = base + run.length;
      for (let length = 2; length <= Math.min(maxRegisteredLength + 1, 6, run.length); length += 1) {
        for (let start = 0; start + length <= run.length; start += 1) {
          const term = run.slice(start, start + length);
          const key = term.toLocaleLowerCase();
          if (registeredLower.has(key)) continue;
          const existing = counts.get(key);
          if (existing) existing.count += 1;
          else counts.set(key, { count: 1, blockIndex, offset: base + start, term });
        }
      }
    }
  });
  const registeredTerms = [...registeredLower];
  const findings: BuiltFinding[] = [];
  const candidates: Array<{ key: string; value: { count: number; blockIndex: number; offset: number; term: string }; nearest: string }> = [];
  for (const [key, value] of counts) {
    if (value.count < 2) continue;
    if (registeredTerms.some((term) => term.includes(key) && term !== key)) continue;
    const nearest = registeredTerms.find((term) => levenshteinOne(key, term));
    if (!nearest) continue;
    candidates.push({ key, value, nearest });
    if (candidates.length >= max) break;
  }
  for (const item of candidates) {
    const block = blocks[item.value.blockIndex]!;
    const nearestCharacter = characters.find((character) =>
      character.name.toLocaleLowerCase() === item.nearest
      || character.aliases.some((alias) => alias.toLocaleLowerCase() === item.nearest)
    );
    const canonical = nearestCharacter?.name ?? item.nearest;
    findings.push({
      blockIndex: item.value.blockIndex,
      finding: makeFinding({
        rule: 'character_alias_unregistered',
        block,
        offset: item.value.offset,
        length: item.key.length,
        match: item.value.term,
        message: `「${item.value.term}」出现 ${item.value.count} 次，与已登记名称「${canonical}」仅差 1 个字，但未登记`,
        suggestion: '若指向该角色，统一为规范名；若是新称呼，请先登记',
        characterId: nearestCharacter?.id ?? null,
        ...(nearestCharacter?.name ? { characterName: nearestCharacter.name } : {}),
        replace: { query: item.value.term, replacement: canonical },
        occurrenceCount: item.value.count
      })
    });
  }
  return findings;
}

/**
 * 运行四条角色称呼规则（纯函数，稳定可复现）。
 * 排序：P1 → P2，同严重度按段落序号与段内偏移，保证双端结果一致。
 */
export function runCharacterRules(
  blocks: readonly ConsistencyTextBlock[],
  characters: readonly CharacterTermSource[],
  options: CharacterRuleOptions = {}
): CharacterRuleFinding[] {
  const enabled = new Set(
    options.rules ?? CHARACTER_CONSISTENCY_RULES.filter((rule) => rule.defaultOn).map((rule) => rule.code)
  );
  if (enabled.size === 0) return [];
  const textBlocks = toTextBlocks(blocks);
  const { terms, registeredLower, aliases } = indexCharacters(characters);
  const occurrences = collectOccurrences(textBlocks, terms);
  const findings: BuiltFinding[] = [];
  if (enabled.has('character_alias_mixed')) {
    findings.push(...buildMixedFindings(textBlocks, occurrences));
  }
  if (enabled.has('character_archived_appearance')) {
    findings.push(...buildArchivedFindings(textBlocks, occurrences));
  }
  if (enabled.has('character_alias_ambiguous')) {
    findings.push(...buildAmbiguousFindings(textBlocks, aliases));
  }
  if (enabled.has('character_alias_unregistered')) {
    findings.push(...buildUnregisteredFindings(
      textBlocks, characters, registeredLower, options.maxUnregistered ?? 20
    ));
  }
  const deduped = new Map(
    findings.map((item) => {
      const finding = item.finding;
      const key = `${finding.rule_code}:${finding.character_id ?? finding.match}:${finding.paragraph_pid ?? 'no-pid'}:${finding.offset}`;
      return [key, item] as const;
    })
  );
  return [...deduped.values()]
    .sort((left, right) => {
      if (left.finding.severity !== right.finding.severity) return left.finding.severity === 'P1' ? -1 : 1;
      if (left.blockIndex !== right.blockIndex) return left.blockIndex - right.blockIndex;
      return left.finding.offset - right.finding.offset;
    })
    .map((item) => item.finding);
}
