import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createWritingFixture,
  destroyWritingFixture,
  type WritingFixture
} from '../../test/writing-fixture';
import { WorkService } from '../writing/work.service';
import { CharacterEntity } from '../database/character.entity';
import { CharacterGrowthEventEntity } from '../database/character-growth-event.entity';
import { CharacterProfileCardEntity } from '../database/character-profile-card.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { CharacterRelationTypeEntity } from '../database/character-relation-type.entity';
import { CharacterProfileCardService } from './character-profile-card.service';

// RA-1 T03 单测（真实 PG）：G2 门禁 + RC-3 / RC-4 / RC-7
// 覆盖：懒生成与命中、版本稳定与变化、并发 ON CONFLICT、批量 Map、
//       关系/写表失败兜底、6/200 卡查询次数（无 N+1）

let fixture: WritingFixture;
let service: CharacterProfileCardService;
let authorId: string;
let workId: string;

beforeEach(async () => {
  fixture = await createWritingFixture();
  authorId = fixture.authorId;
  workId = fixture.workId;
  service = new CharacterProfileCardService(fixture.dataSource);
});

afterEach(async () => {
  await destroyWritingFixture(fixture);
});

async function seedCharacter(overrides: Partial<CharacterEntity> = {}): Promise<CharacterEntity> {
  const name = overrides.name ?? '陈砚';
  return fixture.dataSource.getRepository(CharacterEntity).save({
    id: randomUUID(),
    work_id: workId,
    name,
    name_key: `card_${randomUUID().slice(0, 8)}`,
    personality: '冷静克制，习惯先观察再开口',
    ...overrides
  });
}

async function seedRelationType(
  code: string,
  label: string,
  groupKey: string,
  directed = false
): Promise<CharacterRelationTypeEntity> {
  return fixture.dataSource.getRepository(CharacterRelationTypeEntity).save({
    id: randomUUID(),
    work_id: workId,
    code,
    label,
    group_key: groupKey,
    group_label: groupKey,
    directed,
    reverse_label: directed ? label : null,
    is_builtin: false,
    sort_order: 0
  });
}

async function seedRelation(
  source: CharacterEntity,
  target: CharacterEntity,
  type: CharacterRelationTypeEntity,
  label: string,
  options: { directed?: boolean; reverseLabel?: string } = {}
): Promise<CharacterRelationEntity> {
  const directed = options.directed ?? type.directed;
  return fixture.dataSource.getRepository(CharacterRelationEntity).save({
    id: randomUUID(),
    work_id: workId,
    source_id: source.id,
    target_id: target.id,
    type_id: type.id,
    directed,
    pair_key: `${source.id}:${target.id}`,
    label,
    reverse_label: directed ? (options.reverseLabel ?? label) : null,
    color: '#888888',
    tag: label
  });
}

async function seedGrowthEvent(
  character: CharacterEntity,
  title: string,
  status: 'active' | 'archived' = 'active'
): Promise<CharacterGrowthEventEntity> {
  return fixture.dataSource.getRepository(CharacterGrowthEventEntity).save({
    id: randomUUID(),
    work_id: workId,
    character_id: character.id,
    title,
    status
  });
}

async function cardRows(characterId: string): Promise<CharacterProfileCardEntity[]> {
  return fixture.dataSource
    .getRepository(CharacterProfileCardEntity)
    .find({ where: { work_id: workId, character_id: characterId } });
}

/** 统计一次调用期间的 DB 往返次数（拦截 DataSource.createQueryRunner） */
async function countQueries(run: () => Promise<unknown>): Promise<number> {
  const target = fixture.dataSource as unknown as {
    createQueryRunner: () => { query: (...args: unknown[]) => Promise<unknown> };
  };
  const original = target.createQueryRunner.bind(fixture.dataSource);
  let count = 0;
  target.createQueryRunner = () => {
    const runner = original();
    const originalQuery = runner.query.bind(runner);
    runner.query = (...args: unknown[]) => {
      count += 1;
      return originalQuery(...args);
    };
    return runner;
  };
  try {
    await run();
  } finally {
    target.createQueryRunner = original;
  }
  return count;
}

describe('CharacterProfileCardService · 懒生成与命中', () => {
  it('首次读取生成卡片并落表，二次读取命中同版本同一行', async () => {
    const character = await seedCharacter({ name: '陈砚' });

    const first = await service.getCard(authorId, workId, character.id);
    expect(first).not.toBeNull();
    expect(first!.id).toBeTruthy();
    expect(first!.fallback).toBe(false);
    expect(first!.variant).toBe('normal');
    expect(first!.content).toContain('陈砚');
    expect(first!.content).not.toContain('状态：'); // 无成长事件时整段省略，不留占位
    expect(first!.profile_source).not.toBeNull();

    const rows = await cardRows(character.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.card_version).toBe(first!.card_version);
    expect(typeof rows[0]!.meta).toBe('object');

    const second = await service.getCard(authorId, workId, character.id);
    expect(second!.id).toBe(first!.id);
    expect(second!.card_version).toBe(first!.card_version);
    expect(second!.content).toBe(first!.content);
    expect(await cardRows(character.id)).toHaveLength(1);
  });

  it('跨作品角色返回 null（T04 映射 404 的依据）', async () => {
    const otherWork = (
      await new WorkService(fixture.dataSource).create(authorId, {
        title: '另一部作品',
        description: '跨作品 404 场景'
      })
    ).work.id;
    const character = await seedCharacter();

    const cross = await service.getCards(authorId, otherWork, [character.id]);
    expect(cross.size).toBe(0);
    expect(await service.getCard(authorId, otherWork, character.id)).toBeNull();
    expect(await cardRows(character.id)).toHaveLength(0);
  });

  it('重建幂等：force 重建得到同版本且不产生重复行', async () => {
    const character = await seedCharacter();
    const first = await service.getCard(authorId, workId, character.id);
    const rebuilt = await service.rebuildCard(authorId, workId, character.id);

    expect(rebuilt!.card_version).toBe(first!.card_version);
    expect(rebuilt!.id).toBe(first!.id);
    expect(await cardRows(character.id)).toHaveLength(1);
  });
});

describe('CharacterProfileCardService · 版本哈希（RC-3）', () => {
  it('同输入版本稳定；档案 / 当前状态 / 关系 / 变体变化版本变化', async () => {
    const character = await seedCharacter({ name: '陈砚' });
    const base = await service.getCard(authorId, workId, character.id);
    expect(base).not.toBeNull();

    // 同输入再次读取：版本稳定
    expect((await service.getCard(authorId, workId, character.id))!.card_version).toBe(
      base!.card_version
    );

    // 档案变化（性格）→ 版本变化，旧版本保留（只增不改）
    await fixture.dataSource
      .getRepository(CharacterEntity)
      .update({ id: character.id }, { personality: '变得寡言，开始独自行动' });
    const afterProfile = await service.getCard(authorId, workId, character.id);
    expect(afterProfile!.card_version).not.toBe(base!.card_version);

    // 当前状态变化（新增已确认成长事件）→ 版本变化
    await seedGrowthEvent(character, '接手城北旧案');
    const afterState = await service.getCard(authorId, workId, character.id);
    expect(afterState!.card_version).not.toBe(afterProfile!.card_version);
    expect(afterState!.content).toContain('状态：接手城北旧案');
    expect(afterState!.meta.length).toBeGreaterThan(0);

    // 关系变化 → 版本变化
    const peer = await seedCharacter({ name: '沈九' });
    const type = await seedRelationType('ally', '盟友', 'camp');
    await seedRelation(character, peer, type, '盟友');
    const afterRelation = await service.getCard(authorId, workId, character.id);
    expect(afterRelation!.card_version).not.toBe(afterState!.card_version);

    // 变体不同 → 版本不同
    const focus = await service.getCard(authorId, workId, character.id, 'focus');
    expect(focus!.card_version).not.toBe(afterRelation!.card_version);
    expect(focus!.variant).toBe('focus');
    expect(focus!.content.length).toBeGreaterThanOrEqual(afterRelation!.content.length);
  });

  it('关系按组优先级渲染且只取 top-k；顺序变化即版本变化', async () => {
    const character = await seedCharacter({ name: '陈砚' });
    const kin = await seedCharacter({ name: '陈母' });
    const rival = await seedCharacter({ name: '沈九' });
    const kinship = await seedRelationType('parent', '亲属', 'kinship', true);
    const camp = await seedRelationType('rival', '敌对', 'camp');
    await seedRelation(character, kin, kinship, '母', { reverseLabel: '子' });
    await seedRelation(character, rival, camp, '对手');

    const card = await service.getCard(authorId, workId, character.id);
    expect(card!.content).toContain('关系：母→陈母');
    expect(card!.content.indexOf('陈母')).toBeLessThan(card!.content.indexOf('沈九'));
    expect(card!.meta.relation_ids).toHaveLength(2);

    // 增加第三条关系 → 超出普通卡 top-2，渲染顺序变化 → 版本变化
    const third = await seedCharacter({ name: '周叙' });
    const mentor = await seedRelationType('mentor', '师徒', 'society', true);
    await seedRelation(character, third, mentor, '徒', { reverseLabel: '师' });
    const afterThird = await service.getCard(authorId, workId, character.id);
    expect(afterThird!.card_version).not.toBe(card!.card_version);
    expect(afterThird!.content).not.toContain('沈九'); // 非焦点卡只保留优先级前 2 条
    expect(afterThird!.content).toContain('周叙');
  });

  it('归档成长事件不进入当前状态（只取已确认）', async () => {
    const character = await seedCharacter({ name: '陈砚' });
    await seedGrowthEvent(character, '旧状态', 'archived');
    const card = await service.getCard(authorId, workId, character.id);
    expect(card!.content).not.toContain('状态：');
  });
});

describe('CharacterProfileCardService · 并发与批量', () => {
  it('并发懒生成：ON CONFLICT DO NOTHING 后重查，表内只有一行', async () => {
    const character = await seedCharacter({ name: '陈砚' });

    const [a, b] = await Promise.all([
      service.getCard(authorId, workId, character.id),
      service.getCard(authorId, workId, character.id)
    ]);

    expect(a!.card_version).toBe(b!.card_version);
    expect(a!.id).toBe(b!.id);
    expect(a!.fallback).toBe(false);
    expect(await cardRows(character.id)).toHaveLength(1);
  });

  it('批量返回 Map，缺失角色不入 Map', async () => {
    const first = await seedCharacter({ name: '陈砚' });
    const second = await seedCharacter({ name: '沈九' });

    const map = await service.getCards(authorId, workId, [first.id, randomUUID(), second.id, '']);
    expect(map.size).toBe(2);
    expect(map.get(first.id)!.content).toContain('陈砚');
    expect(map.get(second.id)!.content).toContain('沈九');
  });

  it('6 卡与 200 卡查询次数不随角色数增长（无 N+1，RC-7 前置）', async () => {
    const six: CharacterEntity[] = [];
    for (let i = 0; i < 6; i += 1) six.push(await seedCharacter({ name: `角色${i}` }));
    const sixIds = six.map((character) => character.id);
    const sixQueries = await countQueries(() => service.getCards(authorId, workId, sixIds));
    expect(sixQueries).toBeLessThanOrEqual(10);

    const focusQueries = await countQueries(() =>
      service.getCards(authorId, workId, sixIds, 'focus')
    );
    expect(focusQueries).toBeLessThanOrEqual(10);

    const bulk: Array<{ id: string }> = await fixture.dataSource.query(
      `INSERT INTO characters (id, work_id, name, name_key, personality)
       SELECT gen_random_uuid(), $1, '批量角色' || i, 'bulk_' || i, '性格' || i
       FROM generate_series(1, $2::int) AS i RETURNING id`,
      [workId, 200]
    );
    const bulkIds = bulk.map((row) => row.id);
    const bulkQueries = await countQueries(() => service.getCards(authorId, workId, bulkIds));
    expect(bulkIds).toHaveLength(200);
    expect(bulkQueries).toBeLessThanOrEqual(10);

    const cards = await service.getCards(authorId, workId, bulkIds);
    expect(cards.size).toBe(200);
    expect((await cardRows(bulkIds[0]!)).length).toBe(1);
  });
});

describe('CharacterProfileCardService · 失败兜底（RC-4）', () => {
  it('关系读取失败：省略关系段，仍返回可用卡片', async () => {
    const character = await seedCharacter({ name: '陈砚' });
    const peer = await seedCharacter({ name: '沈九' });
    const type = await seedRelationType('ally', '盟友', 'camp');
    await seedRelation(character, peer, type, '盟友');

    const ds = fixture.dataSource as unknown as {
      query: (sql: string, parameters?: unknown[]) => Promise<unknown>;
    };
    const original = ds.query.bind(fixture.dataSource);
    ds.query = async (sql, parameters) => {
      if (sql.includes('FROM character_relations')) throw new Error('relation db down');
      return original(sql, parameters);
    };

    try {
      const card = await service.getCard(authorId, workId, character.id);
      expect(card).not.toBeNull();
      expect(card!.fallback).toBe(false);
      expect(card!.content).toContain('陈砚');
      expect(card!.content).not.toContain('关系：');
      expect(card!.content.length).toBeGreaterThan(0);
    } finally {
      ds.query = original;
    }
  });

  it('写表失败：返回内存卡片并标记 fallback，恢复后可正常落表', async () => {
    const character = await seedCharacter({ name: '陈砚' });

    const ds = fixture.dataSource as unknown as {
      query: (sql: string, parameters?: unknown[]) => Promise<unknown>;
    };
    const original = ds.query.bind(fixture.dataSource);
    ds.query = async (sql, parameters) => {
      if (sql.includes('INSERT INTO character_profile_cards')) throw new Error('card db down');
      return original(sql, parameters);
    };

    let card: Awaited<ReturnType<typeof service.getCard>>;
    try {
      card = await service.getCard(authorId, workId, character.id);
    } finally {
      ds.query = original;
    }

    expect(card).not.toBeNull();
    expect(card!.fallback).toBe(true);
    expect(card!.id).toBe('');
    expect(card!.content).toContain('陈砚');
    expect(card!.card_version).toBeTruthy();
    expect(await cardRows(character.id)).toHaveLength(0);

    const recovered = await service.getCard(authorId, workId, character.id);
    expect(recovered!.fallback).toBe(false);
    expect(recovered!.id).toBeTruthy();
    expect(await cardRows(character.id)).toHaveLength(1);
  });
});

// RA-1 T07 性能实测（RC-7 P95）：批量读取 6 卡 / 200 卡，预热后统计 P95
describe('CharacterProfileCardService · 性能实测（RC-7 P95）', () => {
  async function seedMany(count: number): Promise<string[]> {
    const rows: Array<{ id: string }> = await fixture.dataSource.query(
      `INSERT INTO characters (id, work_id, name, name_key, personality)
       SELECT gen_random_uuid(), $1, 'perf角色' || i, 'perf_' || i, '性格' || i
       FROM generate_series(1, $2::int) AS i RETURNING id`,
      [workId, count]
    );
    return rows.map((row) => row.id);
  }

  it('6 卡批量读取 P95 ≤ 50ms', async () => {
    const ids = await seedMany(6);
    await service.getCards(authorId, workId, ids); // 预热
    const samples: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      const start = performance.now();
      await service.getCards(authorId, workId, ids);
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.floor(samples.length * 0.95)]!;
    expect(p95).toBeLessThanOrEqual(50);
  });

  it('200 卡批量读取 P95 ≤ 1000ms', async () => {
    const ids = await seedMany(200);
    await service.getCards(authorId, workId, ids); // 预热
    const samples: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const start = performance.now();
      await service.getCards(authorId, workId, ids);
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.floor(samples.length * 0.95)]!;
    expect(p95).toBeLessThanOrEqual(1000);
  });
});
