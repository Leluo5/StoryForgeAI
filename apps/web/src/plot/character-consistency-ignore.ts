import type { CharacterConsistencyRule, CharacterFinding } from './character-consistency';
import { characterIgnoreKey } from './character-consistency';

// W2 · 5c 忽略记录（本地兜底）。
// 主路径已是服务端 consistency_ignores（PUT/DELETE .../ignores，跨设备 + 跨 run 抑制）；
// 这里只在服务端角色称呼规则未开启/不可用时使用，语义与现有一致性中心一致
// （必须填原因、按作品累计），但明确标注「仅本机」，不上报、不宣称已同步。
//
// 键口径（契约口径方案 §四 4.1）：rule + chapter + paragraph_pid + match，**不含 offset**。
// 历史记录按旧 `finding.id`（含 offset）保存，读取时保留并兼容匹配，新写入一律用稳定键。

const KEY_PREFIX = 'editor.consistency.characterIgnore.';

export interface CharacterIgnoreRecord {
  /** 稳定键（`characterIgnoreKey`）；历史记录为旧 finding.id */
  key: string;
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
    return parsed.flatMap((item): CharacterIgnoreRecord[] => {
      if (typeof item !== 'object' || item === null) return [];
      // 兼容旧结构：{ fingerprint, rule_code, reason, ignored_at }，其中 fingerprint 是含 offset 的 finding.id
      const record = item as Partial<CharacterIgnoreRecord> & { fingerprint?: string };
      const key = typeof record.key === 'string' ? record.key : record.fingerprint;
      if (typeof key !== 'string' || !key) return [];
      if (typeof record.reason !== 'string' || typeof record.rule_code !== 'string') return [];
      return [{
        key,
        rule_code: record.rule_code as CharacterConsistencyRule,
        reason: record.reason,
        ignored_at: typeof record.ignored_at === 'string' ? record.ignored_at : new Date(0).toISOString()
      }];
    });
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
  const stable = characterIgnoreKey(finding);
  const records = readCharacterIgnores(workId);
  const next: CharacterIgnoreRecord = {
    key: stable,
    rule_code: finding.rule_code,
    reason: trimmed,
    ignored_at: new Date().toISOString()
  };
  write(workId, records.some((record) => record.key === stable)
    ? records.map((record) => (record.key === stable ? next : record))
    : [...records, next]);
  return next;
}

/** 解除忽略（按稳定键；历史记录按旧 finding.id 也能解除） */
export function removeCharacterIgnore(workId: string, finding: CharacterFinding): void {
  const stable = characterIgnoreKey(finding);
  const legacy = finding.id;
  write(workId, readCharacterIgnores(workId).filter(
    (record) => record.key !== stable && record.key !== legacy
  ));
}

/**
 * 是否已忽略：稳定键优先，同时兼容历史 finding.id（含 offset）。
 * 历史记录只在本地兜底模式生效，且改字后可能失配——这是旧数据的已知限制。
 */
export function isIgnored(records: readonly CharacterIgnoreRecord[], finding: CharacterFinding): boolean {
  const stable = characterIgnoreKey(finding);
  return records.some((record) => record.key === stable || record.key === finding.id);
}

export function ignoreCountByRule(records: readonly CharacterIgnoreRecord[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const record of records) counts[record.rule_code] = (counts[record.rule_code] ?? 0) + 1;
  return counts;
}

export function resetCharacterIgnoresForTest(workId: string): void {
  try { localStorage.removeItem(keyOf(workId)); } catch { /* noop */ }
}
