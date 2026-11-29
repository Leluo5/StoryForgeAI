/**
 * Parse / validate LLM tag-suggestion output and merge with rule-layer hits.
 * Align with: 01-产品与设计/知识库自动打标提示词.md
 */

import {
  TAG_CATEGORIES,
  type NewTagCandidate,
  type TagCategory,
  type TagSuggestionItem,
  type TagSuggestionResult,
} from './tagSuggestion';
import type { RuleHit } from './tagDictionary';
import { normalizeSurface } from './tagDictionary';

const CATEGORY_SET = new Set<string>(TAG_CATEGORIES);

export type MergeOptions = {
  /** Display names already on the entry — always excluded from output */
  existingTagNames?: string[];
  /** Allowed controlled vocabulary display names; LLM items outside this go to candidates or drop */
  allowedTagNames?: string[];
  /** Max suggestions after merge */
  maxSuggestions?: number;
  /** Max new tag candidates */
  maxNewCandidates?: number;
};

export type MergedTagSuggestion = {
  suggestions: Array<TagSuggestionItem & { source: 'rule' | 'llm' | 'both' }>;
  new_tag_candidates: NewTagCandidate[];
  /** True if LLM JSON was unusable and only rules applied */
  llm_dropped: boolean;
};

function clampConfidence(n: unknown): number | null {
  if (typeof n !== 'number' || Number.isNaN(n)) return null;
  if (n < 0 || n > 1) return Math.min(1, Math.max(0, n));
  return n;
}

function asCategory(v: unknown): TagCategory | null {
  if (typeof v !== 'string') return null;
  return CATEGORY_SET.has(v) ? (v as TagCategory) : null;
}

/** Strip optional ```json fences and trim */
export function extractJsonObject(raw: string): string {
  let s = raw.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(s);
  if (fence) s = fence[1].trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start >= 0 && end > start) s = s.slice(start, end + 1);
  return s;
}

/**
 * Parse model text into TagSuggestionResult.
 * Returns null if unrecoverable.
 */
export function parseTagSuggestionResult(raw: string): TagSuggestionResult | null {
  try {
    const text = extractJsonObject(raw);
    const data = JSON.parse(text) as unknown;
    if (!data || typeof data !== 'object') return null;

    const obj = data as Record<string, unknown>;
    const suggestionsIn = Array.isArray(obj.suggestions) ? obj.suggestions : [];
    const candidatesIn = Array.isArray(obj.new_tag_candidates) ? obj.new_tag_candidates : [];

    const suggestions: TagSuggestionItem[] = [];
    for (const item of suggestionsIn) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Record<string, unknown>;
      const name = typeof row.name === 'string' ? row.name.trim() : '';
      if (!name) continue;
      const category = asCategory(row.category);
      if (!category) continue;
      const confidence = clampConfidence(row.confidence);
      if (confidence === null) continue;
      const reason = typeof row.reason === 'string' ? row.reason.trim() : '';
      const slug_hint =
        typeof row.slug_hint === 'string' && row.slug_hint.trim()
          ? row.slug_hint.trim()
          : name;
      suggestions.push({ name, slug_hint, category, confidence, reason: reason || '模型建议' });
    }

    const new_tag_candidates: NewTagCandidate[] = [];
    for (const item of candidatesIn) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Record<string, unknown>;
      const name = typeof row.name === 'string' ? row.name.trim() : '';
      if (!name) continue;
      const category = asCategory(row.category) ?? 'custom';
      const confidence = clampConfidence(row.confidence) ?? 0.5;
      const reason = typeof row.reason === 'string' ? row.reason.trim() : '新词候选';
      new_tag_candidates.push({ name, category, confidence, reason });
    }

    return { suggestions, new_tag_candidates };
  } catch {
    return null;
  }
}

function nameKey(name: string): string {
  return normalizeSurface(name);
}

/**
 * Merge rule hits + LLM result. User existing tags never appear in output.
 * LLM names not in allowed list are moved to new_tag_candidates (or dropped if empty name).
 */
export function mergeTagSuggestions(
  ruleHits: RuleHit[],
  llm: TagSuggestionResult | null,
  options: MergeOptions = {},
): MergedTagSuggestion {
  const maxSug = options.maxSuggestions ?? 8;
  const maxCand = options.maxNewCandidates ?? 3;
  const existing = new Set((options.existingTagNames ?? []).map(nameKey));
  const allowed = options.allowedTagNames
    ? new Set(options.allowedTagNames.map(nameKey))
    : null;

  type Acc = TagSuggestionItem & { source: 'rule' | 'llm' | 'both' };
  const byKey = new Map<string, Acc>();

  for (const h of ruleHits) {
    const k = nameKey(h.name);
    if (!k || existing.has(k)) continue;
    byKey.set(k, {
      name: h.name,
      slug_hint: h.slug,
      category: h.category,
      confidence: h.confidence,
      reason: h.reason,
      source: 'rule',
    });
  }

  const extraCandidates: NewTagCandidate[] = [];

  if (llm) {
    for (const s of llm.suggestions) {
      const k = nameKey(s.name);
      if (!k || existing.has(k)) continue;

      if (allowed && !allowed.has(k)) {
        extraCandidates.push({
          name: s.name,
          category: s.category,
          confidence: s.confidence,
          reason: s.reason || '不在受控词表',
        });
        continue;
      }

      const prev = byKey.get(k);
      if (!prev) {
        byKey.set(k, { ...s, source: 'llm' });
      } else {
        byKey.set(k, {
          ...prev,
          confidence: Math.max(prev.confidence, s.confidence),
          reason: prev.confidence >= s.confidence ? prev.reason : s.reason,
          source: 'both',
        });
      }
    }

    for (const c of llm.new_tag_candidates) {
      const k = nameKey(c.name);
      if (!k || existing.has(k)) continue;
      if (byKey.has(k)) continue;
      if (allowed && allowed.has(k)) {
        // model put controlled term into candidates — promote
        byKey.set(k, {
          name: c.name,
          slug_hint: c.name,
          category: c.category,
          confidence: c.confidence,
          reason: c.reason,
          source: 'llm',
        });
        continue;
      }
      extraCandidates.push(c);
    }
  }

  const suggestions = [...byKey.values()]
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, maxSug);

  const candSeen = new Set<string>();
  const new_tag_candidates: NewTagCandidate[] = [];
  for (const c of extraCandidates) {
    const k = nameKey(c.name);
    if (!k || candSeen.has(k) || existing.has(k) || byKey.has(k)) continue;
    candSeen.add(k);
    new_tag_candidates.push(c);
    if (new_tag_candidates.length >= maxCand) break;
  }

  return {
    suggestions,
    new_tag_candidates,
    llm_dropped: llm === null,
  };
}

/** confidence ≥ threshold and in controlled list → eligible for auto prefill */
export function pickPrefillSlugs(
  merged: MergedTagSuggestion,
  options: { threshold?: number; allowedTagNames?: string[] } = {},
): string[] {
  const threshold = options.threshold ?? 0.8;
  const allowed = options.allowedTagNames
    ? new Set(options.allowedTagNames.map(nameKey))
    : null;

  return merged.suggestions
    .filter((s) => s.confidence >= threshold)
    .filter((s) => (allowed ? allowed.has(nameKey(s.name)) : true))
    .map((s) => s.slug_hint || s.name);
}
