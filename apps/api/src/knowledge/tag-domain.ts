// M3c-5 T02 兼容层：旧库域 library_scope（global/work）↔ 新双域 scope（author/work）
// 说明：T02 只重建标签表与实体，旧标签读写路径仍以旧 API 语义（global/work）对外；
// 此处集中映射，避免各服务重复散落。T03 完成分域服务后由正式实现取代。
import { normalizeTitleKey } from './knowledge.service';

export type LegacyTagScope = 'global' | 'work';
export type TagDomainScope = 'author' | 'work';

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
