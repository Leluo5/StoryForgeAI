// M3c-5 T03 标签分域与分类 · 纯函数单测（不依赖数据库）
// 覆盖：旧库域 ↔ 双域映射、slug 归一化、系统词表分类、自定义兜底。
import { describe, expect, it } from 'vitest';
import {
  classifyTagCategory,
  isSystemTagName,
  SYSTEM_TAG_CATEGORIES,
  TAG_CATEGORIES,
  tagSlug,
  toLegacyTagScope,
  toTagDomainScope
} from './tag-domain';

describe('tag-domain · 域映射', () => {
  it('旧 global → author，旧 work → work', () => {
    expect(toTagDomainScope('global')).toBe('author');
    expect(toTagDomainScope('work')).toBe('work');
  });

  it('新 author → global，新 work → work', () => {
    expect(toLegacyTagScope('author')).toBe('global');
    expect(toLegacyTagScope('work')).toBe('work');
  });

  it('slug 归一化：NFKC + 去空白/分隔符 + 小写', () => {
    expect(tagSlug('  三幕 结构 ')).toBe('三幕结构');
    expect(tagSlug('Sci-Fi_01')).toBe('scifi01');
  });
});

describe('tag-domain · 分类', () => {
  it('系统词表 42 条且分类合法', () => {
    expect(SYSTEM_TAG_CATEGORIES).toHaveLength(42);
    for (const seed of SYSTEM_TAG_CATEGORIES) {
      expect(TAG_CATEGORIES).toContain(seed.category);
    }
  });

  it('按系统词表命中分类', () => {
    expect(classifyTagCategory('玄幻')).toBe('theme');
    expect(classifyTagCategory('伏笔')).toBe('craft');
    expect(classifyTagCategory('燃')).toBe('mood');
    expect(classifyTagCategory('可引用')).toBe('usage');
    expect(classifyTagCategory('穿越')).toBe('element');
  });

  it('归一化后仍能命中（空白/大小写）', () => {
    expect(classifyTagCategory(' 三幕 结构 ')).toBe('craft');
  });

  it('未命中系统词表 → custom', () => {
    expect(classifyTagCategory('我的专属标签')).toBe('custom');
    expect(classifyTagCategory('角色甲')).toBe('custom');
  });

  it('isSystemTagName 与分类一致', () => {
    expect(isSystemTagName('玄幻')).toBe(true);
    expect(isSystemTagName('我的专属标签')).toBe(false);
  });
});
