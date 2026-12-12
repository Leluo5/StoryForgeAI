import type { EntityManager } from 'typeorm';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';

// RA-4 T05：删除全局角色档案后清空 novel 快照引用（技术方案 §3.1 验收）。
// 独立成文件，避免 knowledge.service ↔ 提升服务互相引用形成环。

function plainRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * 按 characterEntryId 清空 novel.structured.characters[].linked_character_id / promoted_at。
 * 只动这两个对齐字段，保留快照其余字段；返回清空的快照条数。
 */
export async function clearNovelCharacterLinks(
  manager: EntityManager,
  authorId: string,
  characterEntryId: string
): Promise<number> {
  const repo = manager.getRepository(KnowledgeEntryEntity);
  const novels = await repo.find({ where: { owner_id: authorId, entry_type: 'novel' } });
  let cleared = 0;
  for (const novel of novels) {
    const structured = plainRecord(novel.structured);
    if (!Array.isArray(structured.characters)) continue;
    let changed = false;
    const characters = structured.characters.map((item) => {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) return item;
      const record = item as Record<string, unknown>;
      if (record.linked_character_id !== characterEntryId) return item;
      changed = true;
      cleared += 1;
      const rest = { ...record };
      delete rest.linked_character_id;
      delete rest.promoted_at;
      return rest;
    });
    if (changed) {
      novel.structured = { ...structured, characters };
      await repo.save(novel);
    }
  }
  return cleared;
}
