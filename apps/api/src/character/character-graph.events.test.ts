import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import type { CharacterGraphChangeEvent } from '@storyforge/contracts';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { env } from '../config/env';
import { CharacterRelationTypeEntity } from '../database/character-relation-type.entity';
import { seedCharacterRelationTypes } from '../database/character-relation-type.seed';
import {
  CHARACTER_GRAPH_LOCAL_BUFFER_LIMIT,
  CharacterGraphEventBus,
  createCharacterGraphRedis
} from './character-graph.events';
import { CharacterService } from './character.service';
import { CharacterRelationService, CharacterRelationTypeService } from './character-relation.service';
import { CharacterMapTaskHandler } from './character-map.handler';
import { MockCharacterMapModelProvider, type CharacterMapOutput } from './character-map.model';

// P1-10：GraphChangeEvent 发布端（真实 PostgreSQL + Redis Stream）
// 覆盖：角色/关系/别名的发布点、无变更不推、AI 建图事件、并发幂等、Redis 不可达降级。

let fixture: WritingFixture;
let redis: Redis;
let bus: CharacterGraphEventBus;
let characters: CharacterService;
let relationTypes: CharacterRelationTypeService;
let relations: CharacterRelationService;
const audit = { record: async () => undefined } as never;

beforeEach(async () => {
  fixture = await createWritingFixture();
  redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 });
  await redis.ping();
  await redis.flushdb();
  bus = new CharacterGraphEventBus(redis, false);
  characters = new CharacterService(fixture.dataSource, audit, undefined, undefined, null, bus);
  relationTypes = new CharacterRelationTypeService(fixture.dataSource, audit, bus);
  relations = new CharacterRelationService(fixture.dataSource, audit, relationTypes, null, bus);
});

afterEach(async () => {
  await bus.dispose();
  await redis.flushdb();
  await redis.quit();
  await destroyWritingFixture(fixture);
});

async function createCharacter(name: string, aliases: string[] = []): Promise<string> {
  const created = await characters.create(fixture.authorId, fixture.workId, {
    name,
    aliases,
    personality: '',
    experience: '',
    attributes: [],
    origin: 'manual'
  });
  return created.id;
}

async function events(since = 0): Promise<CharacterGraphChangeEvent[]> {
  const replay = await bus.replay(fixture.workId, since);
  return replay.events;
}

async function seedTypes(): Promise<CharacterRelationTypeEntity> {
  await seedCharacterRelationTypes(fixture.dataSource.manager, fixture.workId);
  return fixture.dataSource
    .getRepository(CharacterRelationTypeEntity)
    .findOneByOrFail({ work_id: fixture.workId, code: 'kinship_spouse' });
}

describe('CharacterGraphEventBus · 并发 / 顺序 / 去重', () => {
  it('并发发布得到作品内唯一且单调的 seq，重放按 seq 升序且可按游标截断', async () => {
    const published = await Promise.all(
      Array.from({ length: 10 }, () => bus.publish({
        workId: fixture.workId,
        type: 'node_upsert',
        characterId: randomUUID(),
        source: 'character'
      }))
    );
    const seqs = published.map((event) => event.seq);
    expect(new Set(seqs).size).toBe(10);
    expect([...seqs].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    const replay = await bus.replay(fixture.workId, 0);
    expect(replay.events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(replay.truncated).toBe(false);
    expect(new Set(replay.events.map((event) => event.event_id)).size).toBe(10);

    // 游标 7 → 只补 8/9/10（幂等：重复请求同一游标结果一致）
    const tail = await bus.replay(fixture.workId, 7);
    expect(tail.events.map((event) => event.seq)).toEqual([8, 9, 10]);
    expect((await bus.replay(fixture.workId, 7)).events.map((event) => event.event_id))
      .toEqual(tail.events.map((event) => event.event_id));
  });

  it('只向受影响作品发布：作品 B 的 Stream 不包含作品 A 的事件', async () => {
    await bus.publish({ workId: fixture.workId, type: 'edge_rebuild', source: 'character' });
    const other = await bus.replay(randomUUID(), 0);
    expect(other.events).toHaveLength(0);
    expect(other.currentSeq).toBe(0);
  });
});

describe('角色变更 → 事件', () => {
  it('创建 → node_upsert；改名 → alias_change；归档 → node_remove；恢复 → node_upsert', async () => {
    const id = await createCharacter('林远', ['远哥']);
    expect((await events()).map((event) => event.type)).toEqual(['node_upsert']);
    expect((await events())[0]!.payload.character_id).toBe(id);

    await characters.update(fixture.authorId, fixture.workId, id, { name: '林远之' });
    expect((await events()).map((event) => event.type)).toEqual(['node_upsert', 'alias_change']);

    await characters.archive(fixture.authorId, fixture.workId, id);
    expect((await events()).map((event) => event.type))
      .toEqual(['node_upsert', 'alias_change', 'node_remove']);

    await characters.restore(fixture.authorId, fixture.workId, id);
    expect((await events()).map((event) => event.type))
      .toEqual(['node_upsert', 'alias_change', 'node_remove', 'node_upsert']);
  });

  it('仅改非版图字段（personality）→ 无事件；仅改别名 → alias_change；仅改六维 → node_upsert', async () => {
    const id = await createCharacter('苏清');
    expect(await events()).toHaveLength(1);

    await characters.update(fixture.authorId, fixture.workId, id, { personality: '冷静' });
    expect(await events()).toHaveLength(1); // 无可见变更不推

    await characters.update(fixture.authorId, fixture.workId, id, { aliases: ['清儿'] });
    let list = await events();
    expect(list.map((event) => event.type)).toEqual(['node_upsert', 'alias_change']);

    await characters.update(fixture.authorId, fixture.workId, id, { faction: '青云宗' });
    list = await events();
    expect(list.map((event) => event.type)).toEqual(['node_upsert', 'alias_change', 'node_upsert']);
  });

  it('重复归档（已归档）→ 幂等，不重复推 node_remove', async () => {
    const id = await createCharacter('顾行舟');
    await characters.archive(fixture.authorId, fixture.workId, id);
    const afterFirst = (await events()).length;
    await characters.archive(fixture.authorId, fixture.workId, id);
    expect((await events()).length).toBe(afterFirst);
  });
});

describe('关系变更 → 事件', () => {
  it('创建/更新/删除边 → edge_upsert（含源角色与关系 id）；重复创建与空更新不推', async () => {
    const type = await seedTypes();
    const source = await createCharacter('甲');
    const target = await createCharacter('乙');
    const base = (await events()).length;

    const created = await relations.create(fixture.authorId, fixture.workId, {
      source_id: source,
      target_id: target,
      type_id: type.id,
      label: '夫妻'
    });
    expect(created.created).toBe(true);
    let list = await events();
    expect(list).toHaveLength(base + 1);
    expect(list[list.length - 1]).toMatchObject({
      type: 'edge_upsert',
      payload: { character_id: source, relation_id: created.id }
    });

    // 同 pair + type 重复创建 → created=false，不推
    await relations.create(fixture.authorId, fixture.workId, {
      source_id: source,
      target_id: target,
      type_id: type.id,
      label: '夫妻'
    });
    expect((await events()).length).toBe(base + 1);

    // 同值更新 → 不推
    await relations.update(fixture.authorId, fixture.workId, created.id, { label: '夫妻' });
    expect((await events()).length).toBe(base + 1);

    // 改称谓 → 推
    await relations.update(fixture.authorId, fixture.workId, created.id, { label: '结发夫妻' });
    list = await events();
    expect(list).toHaveLength(base + 2);
    expect(list[list.length - 1]!.type).toBe('edge_upsert');

    // 删边 → 推（按源角色出边重算）
    await relations.delete(fixture.authorId, fixture.workId, created.id);
    list = await events();
    expect(list).toHaveLength(base + 3);
    expect(list[list.length - 1]).toMatchObject({
      type: 'edge_upsert',
      payload: { character_id: source }
    });
  });

  it('新增关系类型 → edge_rebuild', async () => {
    await seedTypes();
    const before = (await events()).length;
    await relationTypes.create(fixture.authorId, fixture.workId, {
      label: '同门',
      group_key: 'sect',
      group_label: '门派',
      directed: false
    });
    const list = await events();
    expect(list).toHaveLength(before + 1);
    expect(list[list.length - 1]).toMatchObject({
      type: 'edge_rebuild',
      payload: { source: 'relation_type', reason: 'relation_type_created' }
    });
  });
});

describe('AI 建图 → 事件', () => {
  it('建图落库新增边后发一次 edge_rebuild（reason=character_map_applied）', async () => {
    await seedTypes();
    await createCharacter('甲');
    await createCharacter('乙');
    const output: CharacterMapOutput = {
      relations: [{ from: '甲', to: '乙', relation_type: 'kinship_spouse' }]
    };
    const handler = new CharacterMapTaskHandler(
      fixture.dataSource,
      audit,
      new MockCharacterMapModelProvider({ output }),
      bus
    );
    const before = (await events()).length;
    const result = await handler.handle({
      taskId: randomUUID(),
      authorId: fixture.authorId,
      workId: fixture.workId,
      tool: 'character_map_generate',
      inputSummary: {}
    });
    expect(result.relations_created).toBe(1);
    const list = await events();
    expect(list).toHaveLength(before + 1);
    expect(list[list.length - 1]).toMatchObject({
      type: 'edge_rebuild',
      payload: { source: 'character_map', reason: 'character_map_applied' }
    });
  });

  it('无新增边（角色 < 2）不推事件', async () => {
    const handler = new CharacterMapTaskHandler(
      fixture.dataSource,
      audit,
      new MockCharacterMapModelProvider(),
      bus
    );
    await createCharacter('独行者');
    const before = (await events()).length;
    await handler.handle({
      taskId: randomUUID(),
      authorId: fixture.authorId,
      workId: fixture.workId,
      tool: 'character_map_generate',
      inputSummary: {}
    });
    expect((await events()).length).toBe(before);
  });
});

describe('Redis 不可达降级', () => {
  it('publish 不抛错，进程内序号 / 缓冲 / 广播可用', async () => {
    const dead = createCharacterGraphRedis('redis://127.0.0.1:1');
    const degraded = new CharacterGraphEventBus(dead, false);
    await degraded.onModuleInit();
    expect(degraded.isDegraded).toBe(true);

    const received: CharacterGraphChangeEvent[] = [];
    const unsubscribe = degraded.subscribe(fixture.workId, (event) => received.push(event));

    const first = await degraded.publish({
      workId: fixture.workId,
      type: 'node_upsert',
      characterId: randomUUID(),
      source: 'character'
    });
    const second = await degraded.publish({
      workId: fixture.workId,
      type: 'node_remove',
      characterId: randomUUID(),
      source: 'character'
    });
    expect([first.seq, second.seq]).toEqual([1, 2]);
    expect(received.map((event) => event.seq)).toEqual([1, 2]);

    const replay = await degraded.replay(fixture.workId, 0);
    expect(replay.events.map((event) => event.seq)).toEqual([1, 2]);
    expect(replay.truncated).toBe(false);

    // 本地缓冲有界（不会因单作品长期运行无限增长）；游标回溯超过窗口时由 truncated 标记
    for (let index = 0; index < CHARACTER_GRAPH_LOCAL_BUFFER_LIMIT + 10; index += 1) {
      await degraded.publish({ workId: fixture.workId, type: 'edge_rebuild', source: 'character' });
    }
    const latest = await degraded.replay(fixture.workId, null);
    expect(latest.currentSeq).toBe(2 + CHARACTER_GRAPH_LOCAL_BUFFER_LIMIT + 10);
    const capped = await degraded.replay(fixture.workId, latest.currentSeq - CHARACTER_GRAPH_LOCAL_BUFFER_LIMIT);
    expect(capped.events.length).toBe(CHARACTER_GRAPH_LOCAL_BUFFER_LIMIT);
    const tooOld = await degraded.replay(fixture.workId, 0);
    expect(tooOld.truncated).toBe(true);
    expect(tooOld.events).toHaveLength(0);

    unsubscribe();
    await degraded.dispose();
    try {
      await dead.quit();
    } catch {
      // 连接已失败，忽略
    }
  });

  it('服务写入在事件通道降级时仍成功（可用性优先）', async () => {
    const dead = createCharacterGraphRedis('redis://127.0.0.1:1');
    const degraded = new CharacterGraphEventBus(dead, false);
    await degraded.onModuleInit();
    const service = new CharacterService(fixture.dataSource, audit, undefined, undefined, null, degraded);
    const created = await service.create(fixture.authorId, fixture.workId, {
      name: '降级角色',
      aliases: [],
      personality: '',
      experience: '',
      attributes: [],
      origin: 'manual'
    });
    expect(created.id).toBeTruthy();
    const replay = await degraded.replay(fixture.workId, 0);
    expect(replay.events).toHaveLength(1);
    await degraded.dispose();
    try {
      await dead.quit();
    } catch {
      // ignore
    }
  });
});
