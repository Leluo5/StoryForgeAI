import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Redis } from 'ioredis';
import type { CharacterGraphChangeEvent, CharacterImportFile } from '@storyforge/contracts';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { env } from '../config/env';
import { CharacterEntity } from '../database/character.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { CharacterViewEntity } from '../database/character-view.entity';
import { seedCharacterRelationTypes } from '../database/character-relation-type.seed';
import { AuditService } from '../revision/audit.service';
import { WorkService } from '../writing/work.service';
import { CharacterGraphEventBus } from './character-graph.events';
import { CharacterViewService } from './character-view.service';
import { CharacterService } from './character.service';
import { CharacterAiService, type CandidateItemPayload } from './character-ai.service';
import { CharacterPortabilityService } from './character-portability.service';
import { CharacterAppearanceService } from './character-appearance.service';
import { CharacterPromotionService } from './character-promotion.service';

// 批次 1（T1.1–T1.4）入图一致性集成测试（真实 PostgreSQL + Redis Stream）：
// - AI 候选确认 → 默认视图出现成员 → board 可见 → SSE 通道（总线订阅）收到事件；
// - 导入提交同样补默认视图成员并发布 node_upsert / edge_upsert；
// - 批量确认按实际变更发布、幂等重放不重复推送、跨作品隔离；
// - 出场建档走 CharacterService.create，与手工创建同口径入默认视图。

let fixture: WritingFixture;
let redis: Redis;
let bus: CharacterGraphEventBus;
let views: CharacterViewService;
let characters: CharacterService;
let ai: CharacterAiService;
let portability: CharacterPortabilityService;
let promotion: CharacterPromotionService;
const audit = { record: async () => undefined } as never;

beforeEach(async () => {
  fixture = await createWritingFixture();
  redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1 });
  await redis.ping();
  await redis.flushdb();
  bus = new CharacterGraphEventBus(redis, false);
  views = new CharacterViewService(fixture.dataSource, audit);
  characters = new CharacterService(fixture.dataSource, audit, undefined, undefined, null, bus, views);
  ai = new CharacterAiService(fixture.dataSource, audit, null, bus, views);
  portability = new CharacterPortabilityService(fixture.dataSource, audit, null, bus, views);
  promotion = new CharacterPromotionService(
    characters,
    new CharacterAppearanceService(fixture.dataSource),
    fixture.dataSource
  );
});

afterEach(async () => {
  await bus.dispose();
  await redis.flushdb();
  await redis.quit();
  await destroyWritingFixture(fixture);
});

async function defaultViewId(): Promise<string> {
  const list = await views.list(fixture.authorId, fixture.workId);
  return list.find((view) => view.is_default)!.id;
}

async function boardMemberIds(): Promise<string[]> {
  const board = await views.getBoard(fixture.authorId, fixture.workId, await defaultViewId());
  return board.members.map((member) => member.id);
}

async function events(workId = fixture.workId): Promise<CharacterGraphChangeEvent[]> {
  const replay = await bus.replay(workId, 0);
  return replay.events;
}

/** 落一条 characters_relations 草稿并返回 draftId */
async function seedDraft(idempotencyKey: string, items: CandidateItemPayload[]): Promise<string> {
  const draft = await ai.startDraft(fixture.authorId, fixture.workId, {
    kind: 'characters_relations',
    input_scope: 'work',
    idempotency_key: idempotencyKey
  });
  await ai.commitTaskResult(fixture.authorId, fixture.workId, draft.id, items);
  return draft.id;
}

describe('批次 1 · AI 候选确认入图（T1.1 / T1.2 / T1.4）', () => {
  it('确认角色候选 → 默认视图出现成员 → board 可见 → 事件可收到', async () => {
    const received: CharacterGraphChangeEvent[] = [];
    const unsubscribe = bus.subscribe(fixture.workId, (event) => received.push(event));

    const draftId = await seedDraft('t1-confirm-character', [
      { kind: 'character', payload: { name: 'AI江离', personality: '沉默寡言' }, dependencies: [] }
    ]);
    const confirmed = await ai.confirmItem(fixture.authorId, fixture.workId, draftId, 0);
    const characterId = confirmed.resolved_entity_id!;

    // T1.1：无需手工加入视图，默认视图直接可读
    expect(await boardMemberIds()).toContain(characterId);

    // T1.2：确认后按现有事件口径发 node_upsert
    const nodeEvents = (await events()).filter((event) => event.type === 'node_upsert');
    expect(nodeEvents).toHaveLength(1);
    expect(nodeEvents[0]!.payload).toMatchObject({
      character_id: characterId,
      reason: 'character_ai_confirmed',
      source: 'character'
    });

    // T1.4：SSE 侧订阅（总线 listener 即 SSE 消费通道）能收到同一条事件
    await vi.waitFor(
      () =>
        expect(
          received.some(
            (event) => event.type === 'node_upsert' && event.payload.character_id === characterId
          )
        ).toBe(true),
      { timeout: 5_000, interval: 100 }
    );
    unsubscribe();
  });

  it('确认关系候选 → 发 edge_upsert（character_id 为关系源角色）且默认视图可见关系', async () => {
    await seedCharacterRelationTypes(fixture.dataSource.manager, fixture.workId);
    const left = await characters.create(fixture.authorId, fixture.workId, { name: '甲' });
    const right = await characters.create(fixture.authorId, fixture.workId, { name: '乙' });

    const draftId = await seedDraft('t1-confirm-relation', [
      {
        kind: 'relation',
        payload: {
          source_id: left.id,
          target_id: right.id,
          type_code: 'kinship_spouse',
          label: '夫妻'
        },
        dependencies: []
      }
    ]);
    const confirmed = await ai.confirmItem(fixture.authorId, fixture.workId, draftId, 0);

    const edgeEvents = (await events()).filter((event) => event.type === 'edge_upsert');
    expect(edgeEvents).toHaveLength(1);
    expect(edgeEvents[0]!.payload).toMatchObject({
      character_id: left.id,
      relation_id: confirmed.resolved_entity_id,
      reason: 'relation_ai_confirmed',
      source: 'relation'
    });

    const board = await views.getBoard(fixture.authorId, fixture.workId, await defaultViewId());
    expect(board.relations.map((relation) => relation.id)).toContain(confirmed.resolved_entity_id);
  });

  it('幂等重放不重复发事件；批量确认按实际变更项发布', async () => {
    const draftId = await seedDraft('t1-batch', [
      { kind: 'character', payload: { name: '角色一' }, dependencies: [] },
      { kind: 'character', payload: { name: '角色二' }, dependencies: [] }
    ]);
    const items = await ai.listItems(fixture.authorId, fixture.workId, draftId);

    const batch = await ai.confirmBatch(
      fixture.authorId,
      fixture.workId,
      draftId,
      items.map((item) => item.id)
    );
    expect(batch.confirmed).toBe(2);
    expect((await events()).filter((event) => event.type === 'node_upsert')).toHaveLength(2);

    // 重放同一批（全部已 confirmed）→ 无新增事件
    await ai.confirmBatch(
      fixture.authorId,
      fixture.workId,
      draftId,
      items.map((item) => item.id)
    );
    await ai.confirmItem(fixture.authorId, fixture.workId, draftId, 0);
    expect((await events()).filter((event) => event.type === 'node_upsert')).toHaveLength(2);

    // 两个角色都在默认视图且不重复
    const memberIds = await boardMemberIds();
    expect(memberIds).toHaveLength(2);
  });

  it('跨作品隔离：默认视图成员与图事件按作品隔离', async () => {
    const draftId = await seedDraft('t1-cross-work', [
      { kind: 'character', payload: { name: '本作角色' }, dependencies: [] }
    ]);
    const confirmed = await ai.confirmItem(fixture.authorId, fixture.workId, draftId, 0);

    const other = await new WorkService(fixture.dataSource).create(fixture.authorId, {
      title: '另一个作品',
      description: '跨作品隔离用例'
    });
    const otherDefault = (
      await views.list(fixture.authorId, other.work.id)
    ).find((view) => view.is_default)!;
    const otherBoard = await views.getBoard(fixture.authorId, other.work.id, otherDefault.id);
    expect(otherBoard.members).toEqual([]);
    expect(await events(other.work.id)).toEqual([]);

    // 仍在原作品的默认视图
    expect(await boardMemberIds()).toContain(confirmed.resolved_entity_id);
  });
});

describe('批次 1 · 导入提交入图（T1.3 / T1.4）', () => {
  function makeImportFile(names: string[]): CharacterImportFile {
    return {
      schema_version: 2,
      exported_at: new Date().toISOString(),
      work: { id: fixture.workId, title: '来源作品' },
      relation_types: [
        {
          code: 'enemy',
          label: '宿敌',
          group_key: 'camp',
          group_label: '阵营',
          directed: false,
          is_builtin: false
        }
      ],
      characters: names.map((name, index) => ({
        local_id: `chr_${index}`,
        name,
        identity: null,
        age: null,
        gender: null,
        personality: '',
        experience: '',
        country_region: null,
        faith: null,
        faction: null,
        race: null,
        occupation: null,
        age_band: null,
        attributes: [],
        aliases: [],
        origin: 'manual' as const
      })),
      relations: [
        {
          source_local_id: 'chr_0',
          target_local_id: 'chr_1',
          type_code: 'enemy',
          directed: false,
          label: '仇',
          line_style: 'solid' as const,
          tag: '仇',
          origin: 'manual' as const
        }
      ],
      growth_events: [],
      // 导出视图只覆盖 chr_0：chr_1 / chr_2 未出现在视图里，仍需进入默认视图
      views: [
        { name: '导入板', filters: {}, layout: [{ character_local_id: 'chr_0', x: 10, y: 20 }] }
      ],
      anchors: []
    };
  }

  it('导入提交 → 未出现在导出视图的角色也进默认视图，并按实际新建发布事件', async () => {
    const file = makeImportFile(['导入甲', '导入乙', '导入丙']);
    const preview = await portability.previewImport(fixture.authorId, fixture.workId, {
      file,
      idempotency_key: 't13-preview'
    });
    const summary = await portability.commitImport(fixture.authorId, fixture.workId, {
      preview_job_id: preview.preview_job_id,
      file,
      idempotency_key: 't13-commit',
      mode: 'merge',
      resolutions: []
    });
    expect(summary.characters).toBe(3);
    expect(summary.relations).toBe(1);
    expect(summary.views).toBe(1);

    const imported = await fixture.dataSource
      .getRepository(CharacterEntity)
      .find({ where: { work_id: fixture.workId } });
    const importedIds = imported.map((character) => character.id);
    expect(await boardMemberIds()).toEqual(expect.arrayContaining(importedIds));
    expect(await boardMemberIds()).toHaveLength(3);

    // 视图口径：每作品仅一张默认视图；导入视图为普通视图（is_default = false）
    const allViews = await fixture.dataSource
      .getRepository(CharacterViewEntity)
      .find({ where: { work_id: fixture.workId } });
    expect(allViews.filter((view) => view.is_default)).toHaveLength(1);
    expect(allViews.find((view) => view.name === '导入板')!.is_default).toBe(false);

    const published = await events();
    const nodeEvents = published.filter((event) => event.type === 'node_upsert');
    expect(nodeEvents).toHaveLength(3);
    for (const event of nodeEvents) {
      expect(event.payload).toMatchObject({ reason: 'character_imported', source: 'character' });
      expect(importedIds).toContain(event.payload.character_id);
    }
    const edgeEvents = published.filter((event) => event.type === 'edge_upsert');
    expect(edgeEvents).toHaveLength(1);
    const [importedRelation] = await fixture.dataSource
      .getRepository(CharacterRelationEntity)
      .find({ where: { work_id: fixture.workId } });
    expect(edgeEvents[0]!.payload).toMatchObject({
      reason: 'relation_imported',
      source: 'relation',
      character_id: importedRelation!.source_id,
      relation_id: importedRelation!.id
    });
  });

  it('同幂等键重放 → 返回首次 summary 且不重复发事件', async () => {
    const file = makeImportFile(['幂等甲', '幂等乙']);
    const preview = await portability.previewImport(fixture.authorId, fixture.workId, {
      file,
      idempotency_key: 't13-idem-preview'
    });
    const first = await portability.commitImport(fixture.authorId, fixture.workId, {
      preview_job_id: preview.preview_job_id,
      file,
      idempotency_key: 't13-idem-commit',
      mode: 'merge',
      resolutions: []
    });
    const before = await events();

    const replayed = await portability.commitImport(fixture.authorId, fixture.workId, {
      preview_job_id: preview.preview_job_id,
      file,
      idempotency_key: 't13-idem-commit',
      mode: 'merge',
      resolutions: []
    });
    expect(replayed).toEqual(first);
    expect(await events()).toHaveLength(before.length);
  });
});

describe('批次 1 · 出场建档与手工创建同口径（T1.1 / T1.3）', () => {
  it('出场建档新建角色 → 默认视图可见并发布 node_upsert', async () => {
    const result = await promotion.createFromAppearance(fixture.authorId, fixture.workId, {
      name: '档案角色',
      source: 'manual',
      allow_duplicate: false
    });
    expect(result.status).toBe('created');

    expect(await boardMemberIds()).toContain(result.character_id);
    const nodeEvents = (await events()).filter((event) => event.type === 'node_upsert');
    expect(nodeEvents).toHaveLength(1);
    expect(nodeEvents[0]!.payload).toMatchObject({
      character_id: result.character_id,
      reason: 'character_created',
      source: 'character'
    });
  });

  it('手工创建角色 → 默认视图成员幂等（重复补写不产生重复行）', async () => {
    const created = await characters.create(fixture.authorId, fixture.workId, { name: '手工角色' });
    expect(await boardMemberIds()).toContain(created.id);

    // 事务内再补一次：唯一键兜底，行数不变
    const added = await fixture.dataSource.transaction((manager) =>
      views.addDefaultViewMembers(manager, fixture.workId, [created.id])
    );
    expect(added).toBe(0);
    expect((await boardMemberIds()).filter((id) => id === created.id)).toHaveLength(1);
  });
});
