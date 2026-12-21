import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { KnowledgeTagEntity } from '../database/knowledge-tag.entity';
import { classifyTagCategory, tagSlug, type TagCategory } from './tag-domain';

/**
 * 标签「按域解析或新建」的统一实现（M3c-5 双域 / D-5 输入兼容 name+slug）。
 * 域口径：legacy global → 作者域（scope='author'，work_id 为 NULL）；
 * legacy work → 作品域（scope='work'，work_id 必填）。同一域内按 slug 唯一。
 * 未命中既有标签时以输入值作展示名新建；category 缺省按系统词表分类，显式传入时以其为准
 * （提升流程的角色名 entity 需要强制 category='entity'）。
 */
export async function ensureTags(
  manager: EntityManager,
  authorId: string,
  scope: 'global' | 'work',
  workId: string | null,
  names: string[],
  options: { category?: TagCategory } = {}
): Promise<KnowledgeTagEntity[]> {
  const tagRepo = manager.getRepository(KnowledgeTagEntity);
  const result: KnowledgeTagEntity[] = [];
  const domain = scope === 'work' ? 'work' : 'author';
  for (const rawName of names) {
    const name = rawName.trim();
    if (!name) continue;
    const slug = tagSlug(name);
    if (!slug) continue;
    const where =
      domain === 'author'
        ? { owner_id: authorId, scope: 'author', slug }
        : { work_id: workId ?? '', scope: 'work', slug };
    let tag = await tagRepo.findOneBy(where);
    if (!tag) {
      tag = tagRepo.create({
        id: randomUUID(),
        owner_id: authorId,
        scope: domain,
        work_id: domain === 'work' ? (workId ?? '') : null,
        slug,
        name,
        category: options.category ?? classifyTagCategory(name)
      });
      try {
        await tagRepo.save(tag);
      } catch (err) {
        // 并发同名：唯一索引冲突则重查
        if ((err as { code?: string })?.code !== '23505') throw err;
        tag = await tagRepo.findOneBy(where);
        if (!tag) throw new Error('标签并发创建后仍未找到');
      }
    }
    result.push(tag);
  }
  return result;
}
