// M3c-5 T02/T03 标签双域与分类基础层
// 说明：T02 建表时此处只做旧库域 library_scope（global/work）↔ 新双域 scope（author/work）映射；
// T03 起在此集中「域判定 + 系统词表分类」，供标签服务、建议服务复用。
// 词表与迁移 1762100000000-knowledge-tag-v2.ts 的 SYSTEM_TAG_SEEDS 对齐（42 条，仅 canonical name）。
import { normalizeTitleKey } from './knowledge.service';

export type LegacyTagScope = 'global' | 'work';
export type TagDomainScope = 'author' | 'work';

// 标签分类（与 ck_knowledge_tag_category 一致）
export const TAG_CATEGORIES = [
  'theme',
  'element',
  'craft',
  'mood',
  'usage',
  'entity',
  'custom'
] as const;
export type TagCategory = (typeof TAG_CATEGORIES)[number];

// 标签状态（与 ck_knowledge_tag_status 一致）
export const TAG_STATUSES = ['active', 'disabled', 'merged'] as const;
export type TagStatus = (typeof TAG_STATUSES)[number];

export function isTagCategory(value: string): value is TagCategory {
  return (TAG_CATEGORIES as readonly string[]).includes(value);
}

export function isTagStatus(value: string): value is TagStatus {
  return (TAG_STATUSES as readonly string[]).includes(value);
}

// 旧 global（作者级）→ 新 author；旧 work → 新 work
export function toTagDomainScope(scope: LegacyTagScope): TagDomainScope {
  return scope === 'global' ? 'author' : 'work';
}

// 新 author → 旧 global；新 work → 旧 work
export function toLegacyTagScope(scope: string): LegacyTagScope {
  return scope === 'author' ? 'global' : 'work';
}

// 标签 slug 归一化沿用旧 name_key 规则（NFKC → trim → 小写 → 去分隔符），
// 与迁移中 slug = name_key 保持一致
export function tagSlug(name: string): string {
  return normalizeTitleKey(name);
}

// 系统预置标签（作者域）：与迁移 SYSTEM_TAG_SEEDS 同源同序
export const SYSTEM_TAG_CATEGORIES: ReadonlyArray<{ name: string; category: TagCategory }> = [
  { name: '玄幻', category: 'theme' },
  { name: '仙侠', category: 'theme' },
  { name: '都市', category: 'theme' },
  { name: '科幻', category: 'theme' },
  { name: '历史', category: 'theme' },
  { name: '军事', category: 'theme' },
  { name: '游戏', category: 'theme' },
  { name: '悬疑', category: 'theme' },
  { name: '言情', category: 'theme' },
  { name: '奇幻', category: 'theme' },
  { name: '反转', category: 'element' },
  { name: '救赎', category: 'element' },
  { name: '穿越', category: 'element' },
  { name: '重生', category: 'element' },
  { name: '系统', category: 'element' },
  { name: '权谋', category: 'element' },
  { name: '甜宠', category: 'element' },
  { name: '虐心', category: 'element' },
  { name: '群像', category: 'element' },
  { name: '单女主', category: 'element' },
  { name: '单男主', category: 'element' },
  { name: '三幕结构', category: 'craft' },
  { name: '英雄之旅', category: 'craft' },
  { name: '伏笔', category: 'craft' },
  { name: '悬念', category: 'craft' },
  { name: '对话', category: 'craft' },
  { name: '环境描写', category: 'craft' },
  { name: '节奏', category: 'craft' },
  { name: '视角', category: 'craft' },
  { name: '燃', category: 'mood' },
  { name: '压抑', category: 'mood' },
  { name: '治愈', category: 'mood' },
  { name: '荒诞', category: 'mood' },
  { name: '浪漫', category: 'mood' },
  { name: '紧张', category: 'mood' },
  { name: '幽默', category: 'mood' },
  { name: '可引用', category: 'usage' },
  { name: '待拆解', category: 'usage' },
  { name: '灵感源', category: 'usage' },
  { name: '对标', category: 'usage' },
  { name: '核心设定', category: 'usage' },
  { name: '已归档', category: 'usage' }
];

const SYSTEM_TAG_CATEGORY_BY_SLUG = new Map<string, TagCategory>(
  SYSTEM_TAG_CATEGORIES.map((seed) => [tagSlug(seed.name), seed.category])
);

/** 标签名是否命中系统预置词表（slug 归一后比较） */
export function isSystemTagName(name: string): boolean {
  return SYSTEM_TAG_CATEGORY_BY_SLUG.has(tagSlug(name));
}

/** 按系统词表给出分类；未命中一律归入 custom（自定义标签） */
export function classifyTagCategory(name: string): TagCategory {
  return SYSTEM_TAG_CATEGORY_BY_SLUG.get(tagSlug(name)) ?? 'custom';
}
