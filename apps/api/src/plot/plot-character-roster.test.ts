import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { UnprocessableEntityException } from '@nestjs/common';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { CharacterEntity } from '../database/character.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { CharacterRelationTypeEntity } from '../database/character-relation-type.entity';
import { DerivationSessionEntity } from '../database/derivation-session.entity';
import { PlotNodeCharacterOwnerEntity } from '../database/plot-node-character-owner.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { WorkService } from '../writing/work.service';
import {
  buildCharacterRefContext,
  oneLineOf,
  resolveCharacterRefs,
  resolveRosterSuggestions
} from './plot-character-roster';

let fixture: WritingFixture;
let relationTypeId = '';

beforeEach(async () => {
  fixture = await createWritingFixture();
  relationTypeId = '';
});

afterEach(() => destroyWritingFixture(fixture));

async function seedNode(): Promise<{ treeId: string; nodeId: string }> {
  const trees = fixture.dataSource.getRepository(PlotTreeEntity);
  const tree = await trees.save(
    trees.create({
      id: randomUUID(),
      work_id: fixture.workId,
      title: '主线',
      source: 'manual',
      schema_version: 2,
      version: 1
    })
  );
  const nodes = fixture.dataSource.getRepository(PlotNodeEntity);
  const node = await nodes.save(
    nodes.create({
      id: randomUUID(),
      tree_id: tree.id,
      parent_id: null,
      sibling_order: 0,
      title: '雨夜',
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

async function createCharacter(overrides: Partial<CharacterEntity> = {}): Promise<CharacterEntity> {
  const repository = fixture.dataSource.getRepository(CharacterEntity);
  return repository.save(
    repository.create({
      id: randomUUID(),
      work_id: fixture.workId,
      name: '角色',
      name_key: `key-${randomUUID()}`,
      ...overrides
    })
  );
}

async function own(nodeId: string, characterId: string, isExclusive: boolean): Promise<void> {
  const repository = fixture.dataSource.getRepository(PlotNodeCharacterOwnerEntity);
  await repository.save(
    repository.create({
      id: randomUUID(),
      work_id: fixture.workId,
      node_id: nodeId,
      character_id: characterId,
      is_exclusive: isExclusive
    })
  );
}

async function relate(sourceId: string, targetId: string, label: string, directed = true): Promise<void> {
  if (!relationTypeId) {
    const types = fixture.dataSource.getRepository(CharacterRelationTypeEntity);
    const type = await types.save(
      types.create({
        id: randomUUID(),
        work_id: fixture.workId,
        code: 'mentor',
        label: '师徒',
        group_key: 'social',
        group_label: '社会',
        directed: true,
        reverse_label: '徒弟',
        is_builtin: false,
        sort_order: 0
      })
    );
    relationTypeId = type.id;
  }
  const repository = fixture.dataSource.getRepository(CharacterRelationEntity);
  await repository.save(
    repository.create({
      id: randomUUID(),
      work_id: fixture.workId,
      source_id: sourceId,
      target_id: targetId,
      type_id: relationTypeId,
      directed,
      pair_key: `${sourceId}|${targetId}`,
      label,
      reverse_label: directed ? '徒弟' : null,
      color: '#888888',
      line_style: 'solid',
      tag: label,
      origin: 'manual'
    })
  );
}

describe('plot-character-roster · 建议角色', () => {
  it('归属角色在前（专属优先），一跳关系角色在后并带关系称谓', async () => {
    const { nodeId } = await seedNode();
    const shared = await createCharacter({ name: '配角', identity: '捕快' });
    const owner = await createCharacter({ name: '主角', identity: '侠客', personality: '冷静' });
    const related = await createCharacter({ name: '师父', identity: null, personality: '白发老者，剑法通神。' });
    await own(nodeId, owner.id, true);
    await own(nodeId, shared.id, false);
    await relate(owner.id, related.id, '师徒');

    const result = await resolveRosterSuggestions(fixture.dataSource.manager, fixture.workId, nodeId, 6);
    expect(result.map((item) => item.name)).toEqual(['主角', '配角', '师父']);
    expect(result[0]).toMatchObject({ is_exclusive: true, relation_label: null, one_line: '侠客' });
    expect(result[2]).toMatchObject({ is_exclusive: false, relation_label: '师徒' });
    expect(result[2]!.one_line.startsWith('白发老者')).toBe(true);
  });

  it('归档归属角色不自动带入，且按 limit 截断', async () => {
    const { nodeId } = await seedNode();
    const active = await createCharacter({ name: '甲' });
    const archived = await createCharacter({ name: '乙', status: 'archived', archived_at: new Date() });
    await own(nodeId, active.id, true);
    await own(nodeId, archived.id, true);

    const all = await resolveRosterSuggestions(fixture.dataSource.manager, fixture.workId, nodeId, 6);
    expect(all.map((item) => item.name)).toEqual(['甲']);
    const limited = await resolveRosterSuggestions(fixture.dataSource.manager, fixture.workId, nodeId, 1);
    expect(limited.map((item) => item.name)).toEqual(['甲']);
  });
});

describe('plot-character-roster · 引用校验', () => {
  it('合法引用合并文本来源并回填名称', async () => {
    const character = await createCharacter({ name: '主角' });
    const resolved = await resolveCharacterRefs(
      fixture.dataSource.manager,
      fixture.workId,
      [{ character_id: character.id, name: '别名', source: 'roster' }],
      [{ name: '路人', description: '围观者' }]
    );
    expect(resolved.character_refs).toEqual([character.id]);
    expect(resolved.character_sources).toEqual([
      { character_id: character.id, name: '主角', source: 'roster' },
      { name: '路人', source: 'text' }
    ]);
  });

  it('merged 角色与跨作品角色拒绝引用', async () => {
    const target = await createCharacter({ name: '合并目标' });
    const merged = await createCharacter({
      name: '已合并',
      status: 'merged',
      merged_into_id: target.id
    });
    await expect(
      resolveCharacterRefs(
        fixture.dataSource.manager,
        fixture.workId,
        [{ character_id: merged.id, name: '已合并', source: 'roster' }],
        []
      )
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    const foreignWork = await new WorkService(fixture.dataSource).create(fixture.otherAuthorId, {
      title: '他作',
      description: ''
    });
    const foreign = await createCharacter({ name: '他作角色', work_id: foreignWork.work.id });
    await expect(
      resolveCharacterRefs(
        fixture.dataSource.manager,
        fixture.workId,
        [{ character_id: foreign.id, name: '他作角色', source: 'roster' }],
        []
      )
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });
});

describe('plot-character-roster · 模型上下文', () => {
  it('只输出一句话、状态、关系称谓与专属标记', async () => {
    const { nodeId } = await seedNode();
    const owner = await createCharacter({ name: '主角', identity: '侠客', experience: '绝密经历' });
    const related = await createCharacter({ name: '师父', personality: '剑法通神' });
    await own(nodeId, owner.id, true);
    await relate(owner.id, related.id, '师徒');

    const context = await buildCharacterRefContext(fixture.dataSource.manager, {
      work_id: fixture.workId,
      start_node_id: nodeId,
      character_refs: [owner.id, related.id]
    } as DerivationSessionEntity);

    expect(context).toHaveLength(2);
    expect(context[0]).toMatchObject({ name: '主角', one_line: '侠客', is_exclusive: true });
    expect(context[1]).toMatchObject({ name: '师父', relation_label: '师徒', is_exclusive: false });
    expect(JSON.stringify(context)).not.toContain('绝密经历');
  });

  it('one_line 在无身份时截断性格前 40 字', () => {
    const text = '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十';
    const character = { identity: null, personality: text } as CharacterEntity;
    expect(oneLineOf(character)).toHaveLength(40);
  });
});
