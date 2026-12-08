import { EntityManager } from 'typeorm';
import { CharacterEntity } from '../database/character.entity';
import { LegacyIdMapEntity } from '../database/legacy-id-map.entity';

// RA-0 §3.6/§7.2：role_id → character_id 解析（与迁移 1762200000000 ③ 回填三段同口径）。
// 顺序：① direct（同作品、非 merged 直接命中）→ ② legacy_id_map（domain='character'）→ ③ merged→merged_into_id。
// 未匹配返回 null（由调用方决定是否告警/进未匹配清单），绝不按姓名猜测。

export async function resolveCharacterId(
  manager: EntityManager,
  roleId: string,
  workId?: string | null
): Promise<string | null> {
  if (!roleId) return null;
  const characters = manager.getRepository(CharacterEntity);

  // ① direct：characters.id = role_id 且同作品、非 merged
  const directQb = characters
    .createQueryBuilder('c')
    .select('c.id', 'id')
    .where('c.id = :roleId AND c.status <> :merged', { roleId, merged: 'merged' });
  if (workId) directQb.andWhere('c.work_id = :workId', { workId });
  const direct = await directQb.getRawOne<{ id: string }>();
  if (direct) return direct.id;

  // ② legacy_id_map（domain='character'）→ characters，同作品校验
  const legacyQb = manager
    .getRepository(LegacyIdMapEntity)
    .createQueryBuilder('m')
    .innerJoin(CharacterEntity, 'c', 'c.id = m.new_id')
    .select('c.id', 'id')
    .where('m.domain = :domain AND m.legacy_id = :roleId', { domain: 'character', roleId });
  if (workId) legacyQb.andWhere('c.work_id = :workId', { workId });
  const legacy = await legacyQb.getRawOne<{ id: string }>();
  if (legacy) return legacy.id;

  // ③ merged：解析到 merged_into_id 目标行（目标仍存在且同作品）
  const mergedQb = characters
    .createQueryBuilder('c')
    .innerJoin(CharacterEntity, 't', 't.id = c.merged_into_id')
    .select('t.id', 'id')
    .where('c.id = :roleId AND c.status = :merged', { roleId, merged: 'merged' });
  if (workId) mergedQb.andWhere('t.work_id = :workId', { workId });
  const merged = await mergedQb.getRawOne<{ id: string }>();
  return merged?.id ?? null;
}
