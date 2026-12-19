import type { CharacterConsistencyRule, CharacterFinding } from './character-consistency';

// W2 · 5c 忽略记录（前端本地兜底）。
// 后端一致性中心目前只持久化 W25a 六条规则；角色称呼规则尚未进入服务端 finding 表。
// 为不阻断作者闭环，这里按作品在 localStorage 记录「规则 + 指纹 + 原因 + 次数」，
// 语义与现有一致性中心一致（必须填原因、按作品累计），但不宣称服务端已持久化。
// 后端补齐后（契约新增规则码与位置字段），应迁移到现有 ignore_stats。

const KEY_PREFIX = 'editor.consistency.characterIgnore.';

export interface CharacterIgnoreRecord {
  fingerprint: string;
  rule_code: CharacterConsistencyRule;
  reason: string;
  ignored_at: string;
}

function keyOf(workId: string): string {
  return `${KEY_PREFIX}${workId}`;
}

export function readCharacterIgnores(workId: string): CharacterIgnoreRecord[] {
  try {
    const raw = localStorage.getItem(keyOf(workId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is CharacterIgnoreRecord => (
      typeof item === 'object'
      && item !== null
      && typeof (item as CharacterIgnoreRecord).fingerprint === 'string'
      && typeof (item as CharacterIgnoreRecord).reason === 'string'
      && typeof (item as CharacterIgnoreRecord).rule_code === 'string'
    ));
  } catch {
    return [];
  }
}

function write(workId: string, records: CharacterIgnoreRecord[]): void {
  try {
    localStorage.setItem(keyOf(workId), JSON.stringify(records));
  } catch {
    // 存储不可用时只影响本地忽略，不影响检查
  }
}

/** 记录忽略；原因为空时返回 null（由 UI 阻止并提示） */
export function addCharacterIgnore(workId: string, finding: CharacterFinding, reason: string): CharacterIgnoreRecord | null {
  const trimmed = reason.trim();
  if (!trimmed) return null;
  const records = readCharacterIgnores(workId);
  const existing = records.find((record) => record.fingerprint === finding.id);
  const next: CharacterIgnoreRecord = {
    fingerprint: finding.id,
    rule_code: finding.rule_code,
    reason: trimmed,
    ignored_at: new Date().toISOString()
  };
  write(workId, existing
    ? records.map((record) => (record.fingerprint === finding.id ? next : record))
    : [...records, next]);
  return next;
}

export function isIgnored(records: readonly CharacterIgnoreRecord[], finding: CharacterFinding): boolean {
  return records.some((record) => record.fingerprint === finding.id);
}

export function ignoreCountByRule(records: readonly CharacterIgnoreRecord[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const record of records) counts[record.rule_code] = (counts[record.rule_code] ?? 0) + 1;
  return counts;
}

export function resetCharacterIgnoresForTest(workId: string): void {
  try { localStorage.removeItem(keyOf(workId)); } catch { /* noop */ }
}
