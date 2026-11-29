/**
 * Rule-layer tag dictionary: system presets, synonyms, type priors.
 * Align with: 01-产品与设计/知识库标签系统设计.md 附录 A
 *            01-产品与设计/知识库自动打标提示词.md §五
 */

import type { TagCategory } from './tagSuggestion';

export type SystemTagSeed = {
  name: string;
  /** Normalized slug; defaults to name if omitted (CJK kept as-is) */
  slug?: string;
  category: TagCategory;
  /** Extra surface forms that map to this tag */
  aliases?: string[];
};

/** First-batch system presets (is_system = true when seeded to DB) */
export const SYSTEM_TAG_SEEDS: SystemTagSeed[] = [
  // theme
  { name: '玄幻', category: 'theme', aliases: ['修真世界', '玄幻修真'] },
  { name: '仙侠', category: 'theme', aliases: ['修仙', '仙侠奇缘'] },
  { name: '都市', category: 'theme', aliases: ['现代都市', '都市异能'] },
  { name: '科幻', category: 'theme', aliases: ['硬科幻', '软科幻', '星际'] },
  { name: '历史', category: 'theme', aliases: ['历史架空', '穿越历史'] },
  { name: '军事', category: 'theme' },
  { name: '游戏', category: 'theme', aliases: ['网游', '电竞', '虚拟现实', 'VRMMO'] },
  { name: '悬疑', category: 'theme', aliases: ['推理', '侦探'] },
  { name: '言情', category: 'theme', aliases: ['爱情', '恋爱'] },
  { name: '奇幻', category: 'theme', aliases: ['西方奇幻', '魔幻'] },

  // element
  { name: '反转', category: 'element', aliases: ['大反转', '翻转', '身份反转'] },
  { name: '救赎', category: 'element', aliases: ['自我救赎', '互相救赎'] },
  { name: '穿越', category: 'element', aliases: ['穿越时空', '穿越到异界'] },
  { name: '重生', category: 'element', aliases: ['重生归来', '重活一次'] },
  { name: '系统', category: 'element', aliases: ['金手指系统', '系统流'] },
  { name: '权谋', category: 'element', aliases: ['朝堂', '阴谋'] },
  { name: '甜宠', category: 'element', aliases: ['甜文', '宠文'] },
  { name: '虐心', category: 'element', aliases: ['虐文', '催泪'] },
  { name: '群像', category: 'element', aliases: ['群戏', '多主角'] },
  { name: '单女主', category: 'element', aliases: ['1v1'] },
  { name: '单男主', category: 'element' },

  // craft
  { name: '三幕结构', category: 'craft', aliases: ['三幕', '三幕式'] },
  { name: '英雄之旅', category: 'craft', aliases: ['神话结构', '英雄旅程'] },
  { name: '伏笔', category: 'craft', aliases: ['铺垫', '草蛇灰线'] },
  { name: '悬念', category: 'craft', aliases: ['钩子', '章末钩子', '悬疑点'] },
  { name: '对话', category: 'craft', aliases: ['对白', '潜台词'] },
  { name: '环境描写', category: 'craft', aliases: ['场景描写', '氛围描写'] },
  { name: '节奏', category: 'craft', aliases: ['叙事节奏', '快节奏', '慢热'] },
  { name: '视角', category: 'craft', aliases: ['第一人称', '第三人称', '上帝视角', '有限视角'] },

  // mood
  { name: '燃', category: 'mood', aliases: ['热血', '爽'] },
  { name: '压抑', category: 'mood', aliases: ['沉重', '阴郁'] },
  { name: '治愈', category: 'mood', aliases: ['温暖', '疗愈'] },
  { name: '荒诞', category: 'mood', aliases: ['黑色幽默'] },
  { name: '浪漫', category: 'mood' },
  { name: '紧张', category: 'mood', aliases: ['窒息感', '高压'] },
  { name: '幽默', category: 'mood', aliases: ['搞笑', '轻松'] },

  // usage
  { name: '可引用', category: 'usage', aliases: ['素材', '写作素材'] },
  { name: '待拆解', category: 'usage', aliases: ['待分析', '待拆'] },
  { name: '灵感源', category: 'usage', aliases: ['灵感', '点子'] },
  { name: '对标', category: 'usage', aliases: ['竞品', '对标作品'] },
  { name: '核心设定', category: 'usage', aliases: ['关键设定', '世界观核心'] },
  { name: '已归档', category: 'usage', aliases: ['归档'] },
];

/** Flatten alias → canonical name (display name of seed) */
export function buildSynonymMap(seeds: SystemTagSeed[] = SYSTEM_TAG_SEEDS): Map<string, string> {
  const map = new Map<string, string>();
  for (const seed of seeds) {
    map.set(normalizeSurface(seed.name), seed.name);
    for (const a of seed.aliases ?? []) {
      map.set(normalizeSurface(a), seed.name);
    }
  }
  return map;
}

/** Lowercase + strip spaces for matching; keep CJK */
export function normalizeSurface(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, '');
}

export function slugFromName(name: string): string {
  return normalizeSurface(name);
}

/**
 * Type → category weight boost for rule ranking (additive on confidence, capped at 1).
 * Values are small so they only tip borderline matches.
 */
export const TYPE_CATEGORY_PRIORS: Record<string, Partial<Record<TagCategory, number>>> = {
  novel: { theme: 0.05, element: 0.08, mood: 0.05, craft: 0.03 },
  setting: { theme: 0.05, usage: 0.1 },
  character: { entity: 0.1, mood: 0.05, element: 0.03 },
  plot_template: { craft: 0.12, element: 0.05 },
  technique: { craft: 0.12, usage: 0.08 },
  reference_work: { usage: 0.1, craft: 0.05 },
  inspiration: { usage: 0.1, element: 0.08 },
  article: { craft: 0.05, usage: 0.03 },
  paper: { usage: 0.05 },
  reader_feedback: { usage: 0.08 },
  timeline: { craft: 0.03 },
};

export type RuleHit = {
  name: string;
  slug: string;
  category: TagCategory;
  confidence: number;
  reason: string;
  source: 'rule';
};

/**
 * Scan text for dictionary hits. Simple includes-match on normalized surfaces.
 * Prefer longer alias matches by sorting surfaces by length desc.
 */
export function matchTagsByDictionary(
  text: string,
  options?: {
    seeds?: SystemTagSeed[];
    type?: string;
    excludeNames?: Set<string>;
    baseConfidence?: number;
  },
): RuleHit[] {
  const seeds = options?.seeds ?? SYSTEM_TAG_SEEDS;
  const exclude = options?.excludeNames ?? new Set<string>();
  const base = options?.baseConfidence ?? 0.85;
  const priors = options?.type ? TYPE_CATEGORY_PRIORS[options.type] ?? {} : {};

  const surfaces: { surface: string; seed: SystemTagSeed }[] = [];
  for (const seed of seeds) {
    surfaces.push({ surface: normalizeSurface(seed.name), seed });
    for (const a of seed.aliases ?? []) {
      surfaces.push({ surface: normalizeSurface(a), seed });
    }
  }
  surfaces.sort((a, b) => b.surface.length - a.surface.length);

  const haystack = normalizeSurface(text);
  const seen = new Set<string>();
  const hits: RuleHit[] = [];

  for (const { surface, seed } of surfaces) {
    if (!surface || seen.has(seed.name)) continue;
    if (exclude.has(seed.name) || exclude.has(normalizeSurface(seed.name))) continue;
    if (!haystack.includes(surface)) continue;

    seen.add(seed.name);
    const boost = priors[seed.category] ?? 0;
    const confidence = Math.min(1, base + boost);
    hits.push({
      name: seed.name,
      slug: seed.slug ?? slugFromName(seed.name),
      category: seed.category,
      confidence,
      reason: `词表命中「${surface}」`,
      source: 'rule',
    });
  }

  return hits;
}
