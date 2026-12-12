import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createWritingFixture,
  destroyWritingFixture,
  type WritingFixture
} from '../../../test/writing-fixture';
import { env } from '../../config/env';
import { CharacterAliasEntity } from '../../database/character-alias.entity';
import { CharacterEntity } from '../../database/character.entity';
import { CharacterRelationEntity } from '../../database/character-relation.entity';
import { CharacterRelationTypeEntity } from '../../database/character-relation-type.entity';
import { ChapterCharacterAppearanceEntity } from '../../database/chapter-character-appearance.entity';
import { KnowledgeEntryEntity } from '../../database/knowledge-entry.entity';
import { KnowledgeEntryTagEntity } from '../../database/knowledge-entry-tag.entity';
import { KnowledgeTagEntity } from '../../database/knowledge-tag.entity';
import { PlotNodeCharacterOwnerEntity } from '../../database/plot-node-character-owner.entity';
import { PlotNodeEntity } from '../../database/plot-node.entity';
import { PlotTreeEntity } from '../../database/plot-tree.entity';
import { normalizeAliasKey, normalizeName } from '../character-candidate.normalize';
import { SubgraphSourceLoader } from './source-loader.service';

// M3c-7 T02 数据源适配测试（真实 PostgreSQL）
// 真源：技术方案 §2.1/§4.3/§8、任务规划 T02、门禁 G1
// 覆盖：查询次数与数据量无关（无 N+1）、跨作品隔离（D11）、RA-0 合并视图开关退化、
// 节点归属映射、悬空关系、标签域过滤、查询计划走索引。

let fixture: WritingFixture;
let loader: SubgraphSourceLoader;
let originalLinking: boolean;

beforeEach(async () => {
  fixture = await createWritingFixture();
  loader = new SubgraphSourceLoader(fixture.dataSource);
  originalLinking = env.CHARACTER_PROFILE_LINKING;
});

afterEach(() => {
  env.CHARACTER_PROFILE_LINKING = originalLinking;
  vi.restoreAllMocks();
  destroyWritingFixture(fixture);
});

async function createCharacter(options?: {
  name?: string;
  workId?: string;
  profileMode?: 'detached' | 'linked';
  sourceCharacterId?: string | null;
  archivedAt?: Date | null;
  mergedIntoId?: string | null;
}): Promise<string> {
  const name = options?.name ?? `角色${randomUUID().slice(0, 8)}`;
  const repo = fixture.dataSource.getRepository(CharacterEntity);
  const saved = await repo.save(
    repo.create({
      id: randomUUID(),
      work_id: options?.workId ?? fixture.workId,
      name,
      name_key: normalizeName(name),
      personality: '',
      experience: '',
      attributes: [],
      status: 'active',
      origin: 'manual',
      version: 1,
      profile_mode: options?.profileMode ?? 'detached',
      source_character_id: options?.sourceCharacterId ?? null,
      profile_overrides: {},
      archived_at: options?.archivedAt ?? null,
      merged_into_id: options?.mergedIntoId ?? null
    })
  );
  return saved.id;
}

async function createRelation(
  workId: string,
  sourceId: string,
  targetId: string,
  typeCode = 'camp_nemesis'
): Promise<string> {
  const type = await fixture.dataSource
    .getRepository(CharacterRelationTypeEntity)
    .findOneByOrFail({ work_id: workId, code: typeCode });
  const repo = fixture.dataSource.getRepository(CharacterRelationEntity);
  const saved = await repo.save(
    repo.create({
      id: randomUUID(),
      work_id: workId,
      source_id: sourceId,
      target_id: targetId,
      type_id: type.id,
      directed: type.directed,
      pair_key: `${sourceId}:${targetId}`,
      label: type.label,
      reverse_label: type.reverse_label,
      color: '#888888',
      line_style: 'solid',
      tag: type.label,
      origin: 'manual'
    })
  );
  return saved.id;
}

async function createGlobalEntry(structured: Record<string, unknown>): Promise<string> {
  const repo = fixture.dataSource.getRepository(KnowledgeEntryEntity);
  const saved = await repo.save(
    repo.create({
      id: randomUUID(),
      owner_id: fixture.authorId,
      library_scope: 'global',
      work_id: null,
      entry_type: 'character',
      type_source: 'manual',
      title: '林砚全局档案',
      title_key: randomUUID(),
      original_text: '原始素材',
      content_hash: randomUUID().replace(/-/g, '').padEnd(64, '0').slice(0, 64),
      search_text: '',
      structured,
      structure_status: 'ready',
      deleted_at: null,
      origin: 'manual',
      version: 1
    })
  );
  return saved.id;
}

async function createTag(options: {
  scope: 'author' | 'work';
  workId: string | null;
  status?: string;
  name?: string;
}): Promise<string> {
  const name = options.name ?? `标签${randomUUID().slice(0, 6)}`;
  const repo = fixture.dataSource.getRepository(KnowledgeTagEntity);
  const saved = await repo.save(
    repo.create({
      id: randomUUID(),
      owner_id: fixture.authorId,
      scope: options.scope,
      work_id: options.workId,
      slug: randomUUID().slice(0, 8),
      name,
      category: 'custom',
      status: options.status ?? 'active'
    })
  );
  return saved.id;
}

async function linkTag(entryId: string, tagId: string): Promise<void> {
  const repo = fixture.dataSource.getRepository(KnowledgeEntryTagEntity);
  await repo.save(repo.create({ entry_id: entryId, tag_id: tagId }));
}

async function createTreeWithNode(workId: string): Promise<{ treeId: string; nodeId: string }> {
  const treeRepo = fixture.dataSource.getRepository(PlotTreeEntity);
  const tree = await treeRepo.save(
    treeRepo.create({
      id: randomUUID(),
      work_id: workId,
      title: '主线',
      source: 'manual',
      schema_version: 1,
      version: 1
    })
  );
  const nodeRepo = fixture.dataSource.getRepository(PlotNodeEntity);
  const node = await nodeRepo.save(
    nodeRepo.create({
      id: randomUUID(),
      tree_id: tree.id,
      parent_id: null,
      branch_id: null,
      sibling_order: 0,
      title: '节点一',
      summary: null,
      content: '',
      attributes: {},
      position_x: 0,
      position_y: 0,
      group_id: null,
      origin: 'manual'
    })
  );
  return { treeId: tree.id, nodeId: node.id };
}

async function assignOwner(workId: string, nodeId: string, characterId: string): Promise<void> {
  const repo = fixture.dataSource.getRepository(PlotNodeCharacterOwnerEntity);
  await repo.save(
    repo.create({ id: randomUUID(), work_id: workId, node_id: nodeId, character_id: characterId })
  );
}

async function createOtherWork(): Promise<string> {
  const { WorkService } = await import('../../writing/work.service');
  const created = await new WorkService(fixture.dataSource).create(fixture.authorId, {
    title: '另一作品',
    description: ''
  });
  return created.work.id;
}

describe('SubgraphSourceLoader · 批量查询（G1 无 N+1）', () => {
  it('查询次数与角色数量无关', async () => {
    await createCharacter();
    const spy = vi.spyOn(fixture.dataSource, 'query');
    await loader.load(fixture.authorId, fixture.workId);
    const baseline = spy.mock.calls.length;
    // 6 次批量查询：角色 / 别名 / 关系 / 节点 / 归属 / 标签（无 linked 角色时不触发 RA-0 两次查询）
    expect(baseline).toBe(6);

    for (let index = 0; index < 20; index += 1) await createCharacter();
    await loader.load(fixture.authorId, fixture.workId);
    expect(spy.mock.calls.length).toBe(baseline * 2);
  });
});

describe('SubgraphSourceLoader · 跨作品隔离（D11）', () => {
  it('其他作品的角色、关系、节点、标签不进入快照', async () => {
    const local = await createCharacter({ name: '本作甲' });
    const peer = await createCharacter({ name: '本作乙' });
    await createRelation(fixture.workId, local, peer);

    const otherWorkId = await createOtherWork();
    const otherA = await createCharacter({ name: '他作甲', workId: otherWorkId });
    const otherB = await createCharacter({ name: '他作乙', workId: otherWorkId });
    await createRelation(otherWorkId, otherA, otherB);
    const { nodeId } = await createTreeWithNode(otherWorkId);
    await assignOwner(otherWorkId, nodeId, otherA);

    const data = await loader.load(fixture.authorId, fixture.workId);
    expect(data.characters.map((character) => character.id).sort()).toEqual([local, peer].sort());
    expect(data.relations).toHaveLength(1);
    expect(data.nodes).toHaveLength(0);
    expect(data.nodeById.size).toBe(0);
    expect(data.tagsByCharacter.size).toBe(0);
  });

  it('归档与已合并角色不入图，指向它们的边进 danglingRelations', async () => {
    const active = await createCharacter({ name: '在场角色' });
    const archived = await createCharacter({ name: '归档角色', archivedAt: new Date() });
    const merged = await createCharacter({
      name: '合并角色',
      mergedIntoId: active
    });
    const danglingId = await createRelation(fixture.workId, active, archived);
    const mergedRelationId = await createRelation(fixture.workId, active, merged);

    const data = await loader.load(fixture.authorId, fixture.workId);
    expect(data.characters.map((character) => character.id)).toEqual([active]);
    expect(data.relations).toHaveLength(0);
    expect(data.danglingRelations.map((relation) => relation.id).sort()).toEqual(
      [danglingId, mergedRelationId].sort()
    );
    // 悬空边不登记邻接表，避免 T04 误用
    expect(data.relationsByCharacter.size).toBe(0);
  });
});

describe('SubgraphSourceLoader · 合并视图（RA-0）', () => {
  it('开关开启时取全局档案，关闭时退化为空 Map', async () => {
    const entryId = await createGlobalEntry({
      identity: '全局身份',
      personality: ['冷静', '谨慎'],
      background: '全局背景'
    });
    const characterId = await createCharacter({
      name: '林砚',
      profileMode: 'linked',
      sourceCharacterId: entryId
    });

    env.CHARACTER_PROFILE_LINKING = true;
    const linked = await loader.load(fixture.authorId, fixture.workId);
    const profile = linked.profiles.get(characterId);
    expect(profile?.profile_source.mode).toBe('linked');
    expect(profile?.merged.identity).toBe('全局身份');
    expect(profile?.merged.personality).toBe('冷静、谨慎');
    expect(profile?.merged.experience).toBe('全局背景');
    // name 永远取作品列（ADR-0004 决策 7）
    expect(profile?.merged.name).toBeUndefined();

    env.CHARACTER_PROFILE_LINKING = false;
    const detached = await loader.load(fixture.authorId, fixture.workId);
    expect(detached.profiles.size).toBe(0);
    expect(detached.characterById.get(characterId)?.name).toBe('林砚');
  });

  it('别名进入合并视图（作品别名 + 全局别名并集）', async () => {
    const entryId = await createGlobalEntry({ aliases: ['阿砚', '小砚'] });
    const characterId = await createCharacter({
      name: '林砚',
      profileMode: 'linked',
      sourceCharacterId: entryId
    });
    const aliasRepo = fixture.dataSource.getRepository(CharacterAliasEntity);
    await aliasRepo.save(
      aliasRepo.create({
        id: randomUUID(),
        work_id: fixture.workId,
        character_id: characterId,
        alias: '阿砚',
        alias_key: normalizeAliasKey('阿砚')
      })
    );

    env.CHARACTER_PROFILE_LINKING = true;
    const data = await loader.load(fixture.authorId, fixture.workId);
    expect([...(data.profiles.get(characterId)?.merged.aliases ?? [])].sort()).toEqual(
      ['小砚', '阿砚'].sort()
    );
  });
});

describe('SubgraphSourceLoader · 节点归属与标签', () => {
  it('节点归属双向登记，仅保留本作品可用角色', async () => {
    const characterId = await createCharacter({ name: '林砚' });
    const archivedId = await createCharacter({ name: '归档', archivedAt: new Date() });
    const { nodeId } = await createTreeWithNode(fixture.workId);
    await assignOwner(fixture.workId, nodeId, characterId);
    await assignOwner(fixture.workId, nodeId, archivedId);

    const data = await loader.load(fixture.authorId, fixture.workId);
    expect(data.nodes.map((node) => node.id)).toEqual([nodeId]);
    expect(data.characterIdsByNode.get(nodeId)).toEqual([characterId]);
    expect(data.nodeIdsByCharacter.get(characterId)).toEqual([nodeId]);
    expect(data.nodeIdsByCharacter.has(archivedId)).toBe(false);
  });

  it('标签只取 author 域与当前作品域的 active 标签', async () => {
    const entryId = await createGlobalEntry({ identity: '全局身份' });
    const characterId = await createCharacter({
      name: '林砚',
      profileMode: 'linked',
      sourceCharacterId: entryId
    });
    const workTag = await createTag({ scope: 'work', workId: fixture.workId, name: '权谋' });
    const authorTag = await createTag({ scope: 'author', workId: null, name: '复仇' });
    const disabledTag = await createTag({
      scope: 'work',
      workId: fixture.workId,
      status: 'disabled',
      name: '停用标签'
    });
    const foreignTag = await createTag({ scope: 'work', workId: await createOtherWork(), name: '外作标签' });
    for (const tagId of [workTag, authorTag, disabledTag, foreignTag]) {
      await linkTag(entryId, tagId);
    }

    const data = await loader.load(fixture.authorId, fixture.workId);
    expect([...(data.tagsByCharacter.get(characterId) ?? [])].sort()).toEqual(
      ['复仇', '权谋'].sort()
    );
  });

  it('未链接全局档案的作品角色没有标签', async () => {
    const characterId = await createCharacter();
    const data = await loader.load(fixture.authorId, fixture.workId);
    expect(data.tagsByCharacter.has(characterId)).toBe(false);
  });

  it('传入 chapterId 时加载章节出场（+1 次查询），未传时为空', async () => {
    const characterId = await createCharacter({ name: '林砚' });
    const repo = fixture.dataSource.getRepository(ChapterCharacterAppearanceEntity);
    await repo.save(
      repo.create({
        id: randomUUID(),
        work_id: fixture.workId,
        chapter_id: fixture.chapterId,
        character_id: characterId,
        source: 'manual',
        confidence: '1',
        deleted_at: null
      })
    );

    const withoutChapter = await loader.load(fixture.authorId, fixture.workId);
    expect(withoutChapter.chapterAppearances).toEqual([]);

    const spy = vi.spyOn(fixture.dataSource, 'query');
    const withChapter = await loader.load(fixture.authorId, fixture.workId, {
      chapterId: fixture.chapterId
    });
    expect(spy.mock.calls.length).toBe(7);
    expect(withChapter.chapterAppearances).toEqual([{ character_id: characterId, confidence: 1 }]);
  });
});

describe('SubgraphSourceLoader · 查询计划（G1 走索引）', () => {
  it('角色与关系按 work_id 的查询命中索引', async () => {
    await createCharacter();
    const plan = await fixture.dataSource.transaction(async (manager) => {
      await manager.query('SET LOCAL enable_seqscan = off');
      const characterPlan = await manager.query<Array<Record<string, string>>>(
        `EXPLAIN SELECT c.id FROM characters c
          WHERE c.work_id = $1 AND c.archived_at IS NULL AND c.merged_into_id IS NULL`,
        [fixture.workId]
      );
      const relationPlan = await manager.query<Array<Record<string, string>>>(
        'EXPLAIN SELECT r.id FROM character_relations r WHERE r.work_id = $1',
        [fixture.workId]
      );
      return [...characterPlan, ...relationPlan]
        .map((row) => row['QUERY PLAN'] ?? '')
        .join('\n');
    });
    expect(plan).toMatch(/Index Scan|Index Only Scan|Bitmap Index Scan/);
    expect(plan).not.toMatch(/Seq Scan on characters|Seq Scan on character_relations/);
  });
});
