import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { CharacterEntity } from '../database/character.entity';
import { CharacterProfileCardService } from './character-profile-card.service';

// RA-1 T08 单测（真实 PG）：卡片版本保留与归档
// 设计见 docs/02-技术与架构/角色人设压缩卡技术方案.md §3.2、§5
// 覆盖：热表只保留最近 5 版、更早版本归档到冷表、不删除当前版本、
//       按 variant 分组、批量角色独立保留、不足 5 版不归档、幂等、
//       写入时懒触发、归档失败不阻断读取

let fixture: WritingFixture;
let service: CharacterProfileCardService;
let authorId: string;
let workId: string;

// 热表保留版本数（技术方案 §3.2：默认保留最近 5 个版本）
const RETENTION = 5;

beforeEach(async () => {
  fixture = await createWritingFixture();
  authorId = fixture.authorId;
  workId = fixture.workId;
  service = new CharacterProfileCardService(fixture.dataSource);
});

afterEach(async () => {
  await destroyWritingFixture(fixture);
});

async function seedCharacter(name = '陈砚'): Promise<CharacterEntity> {
  return fixture.dataSource.getRepository(CharacterEntity).save({
    id: randomUUID(),
    work_id: workId,
    name,
    name_key: `archive_${randomUUID().slice(0, 8)}`,
    personality: '冷静克制，习惯先观察再开口'
  });
}

/** 在热表直接插入 n 个不同版本，generated_at 递增（v1 最旧、vN 最新） */
async function seedVersions(
  characterId: string,
  count: number,
  variant: 'normal' | 'focus' = 'normal'
): Promise<void> {
  for (let i = 1; i <= count; i += 1) {
    await fixture.dataSource.query(
      `INSERT INTO character_profile_cards
         (id, work_id, character_id, variant, card_version, content, meta, generated_at)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, '{}'::jsonb,
               now() + ($6 || ' milliseconds')::interval)`,
      [workId, characterId, variant, `v${i}`, `第 ${i} 版人设卡`, `${(i - 1) * 1000}`]
    );
  }
}

interface CardVersionRow {
  card_version: string;
  generated_at: Date;
  archived_at?: Date;
}

async function hotRows(characterId: string, variant = 'normal'): Promise<CardVersionRow[]> {
  return fixture.dataSource.query<CardVersionRow[]>(
    `SELECT card_version, generated_at
     FROM character_profile_cards
     WHERE work_id = $1 AND character_id = $2 AND variant = $3
     ORDER BY generated_at DESC, card_version DESC`,
    [workId, characterId, variant]
  );
}

async function archivedRows(characterId: string, variant = 'normal'): Promise<CardVersionRow[]> {
  return fixture.dataSource.query<CardVersionRow[]>(
    `SELECT card_version, generated_at, archived_at
     FROM character_profile_cards_archive
     WHERE work_id = $1 AND character_id = $2 AND variant = $3
     ORDER BY generated_at DESC, card_version DESC`,
    [workId, characterId, variant]
  );
}

describe('CharacterProfileCardArchive · 保留策略（§3.2、§5）', () => {
  it('热表只保留最近 5 版，更早版本归档到冷表', async () => {
    const character = await seedCharacter();
    await seedVersions(character.id, 7);

    await service.archiveExcessVersions(workId, [character.id], 'normal');

    const hot = await hotRows(character.id);
    expect(hot).toHaveLength(RETENTION);
    expect(hot.map((row) => row.card_version)).toEqual(['v7', 'v6', 'v5', 'v4', 'v3']);

    const archived = await archivedRows(character.id);
    expect(archived).toHaveLength(2);
    expect(archived.map((row) => row.card_version).sort()).toEqual(['v1', 'v2']);
    // 归档时间可审计
    expect(archived.every((row) => row.archived_at instanceof Date)).toBe(true);
    // 归档行保留原始生成时间与正文，仍可追溯
    const oldest = await fixture.dataSource.query(
      `SELECT content, generated_at FROM character_profile_cards_archive
       WHERE work_id = $1 AND character_id = $2 AND card_version = 'v1'`,
      [workId, character.id]
    );
    expect(oldest).toHaveLength(1);
    expect(String(oldest[0]!.content)).toContain('第 1 版人设卡');
  });

  it('不删除当前版本：最新版永远留在热表', async () => {
    const character = await seedCharacter();
    await seedVersions(character.id, 10);

    await service.archiveExcessVersions(workId, [character.id], 'normal');

    const hot = await hotRows(character.id);
    expect(hot).toHaveLength(RETENTION);
    expect(hot[0]!.card_version).toBe('v10');
    expect((await archivedRows(character.id)).map((row) => row.card_version)).not.toContain('v10');
  });

  it('不足 5 版不归档；重复调用幂等', async () => {
    const character = await seedCharacter();
    await seedVersions(character.id, 4);

    await service.archiveExcessVersions(workId, [character.id], 'normal');
    expect(await hotRows(character.id)).toHaveLength(4);
    expect(await archivedRows(character.id)).toHaveLength(0);

    await service.archiveExcessVersions(workId, [character.id], 'normal');
    expect(await archivedRows(character.id)).toHaveLength(0);
  });

  it('按 variant 分组归档：普通卡归档不影响焦点卡', async () => {
    const character = await seedCharacter();
    await seedVersions(character.id, 6, 'normal');
    await seedVersions(character.id, 3, 'focus');

    await service.archiveExcessVersions(workId, [character.id], 'normal');

    expect(await hotRows(character.id, 'normal')).toHaveLength(RETENTION);
    expect(await archivedRows(character.id, 'normal')).toHaveLength(1);
    expect(await hotRows(character.id, 'focus')).toHaveLength(3);
    expect(await archivedRows(character.id, 'focus')).toHaveLength(0);
  });

  it('批量角色各自独立保留 5 版', async () => {
    const first = await seedCharacter('陈砚');
    const second = await seedCharacter('沈九');
    await seedVersions(first.id, 6);
    await seedVersions(second.id, 4);

    await service.archiveExcessVersions(workId, [first.id, second.id], 'normal');

    expect(await hotRows(first.id)).toHaveLength(RETENTION);
    expect(await archivedRows(first.id)).toHaveLength(1);
    expect(await hotRows(second.id)).toHaveLength(4);
    expect(await archivedRows(second.id)).toHaveLength(0);
  });
});

describe('CharacterProfileCardArchive · 懒触发', () => {
  it('档案变化重建产生新版本时自动归档，热表不超过 5 版', async () => {
    const character = await seedCharacter();
    const characters = fixture.dataSource.getRepository(CharacterEntity);
    let currentVersion = '';
    // 每次改性格强制产生新版本，经 getCard 懒生成落表（触发归档）
    for (let i = 1; i <= 7; i += 1) {
      await characters.update({ id: character.id }, { personality: `第 ${i} 版性格设定` });
      const card = await service.getCard(authorId, workId, character.id);
      expect(card).not.toBeNull();
      currentVersion = card!.card_version;
    }

    const hot = await hotRows(character.id);
    expect(hot.length).toBeLessThanOrEqual(RETENTION);
    const archived = await archivedRows(character.id);
    expect(archived.length).toBeGreaterThanOrEqual(7 - RETENTION);

    // 当前版本（最后一次生成）仍在热表，读取正常
    expect(hot.some((row) => row.card_version === currentVersion)).toBe(true);
    const current = await service.getCard(authorId, workId, character.id);
    expect(current).not.toBeNull();
    expect(current!.card_version).toBe(currentVersion);
  });

  it('归档失败不阻断卡片读取（§3.4 兜底）', async () => {
    const character = await seedCharacter();
    await seedVersions(character.id, 7);

    const ds = fixture.dataSource as unknown as {
      query: (sql: string, parameters?: unknown[]) => Promise<unknown>;
    };
    const original = ds.query.bind(fixture.dataSource);
    ds.query = async (sql, parameters) => {
      if (sql.includes('character_profile_cards_archive')) throw new Error('archive db down');
      return original(sql, parameters);
    };

    try {
      const card = await service.getCard(authorId, workId, character.id);
      expect(card).not.toBeNull();
      expect(card!.fallback).toBe(false);
      expect(card!.content).toContain('陈砚');
    } finally {
      ds.query = original;
    }
  });
});
