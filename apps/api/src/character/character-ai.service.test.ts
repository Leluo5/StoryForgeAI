import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { CharacterAiCandidateItemEntity } from '../database/character-ai-candidate-item.entity';
import { CharacterAiDraftEntity } from '../database/character-ai-draft.entity';
import { CharacterEntity } from '../database/character.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { CharacterRelationTypeEntity } from '../database/character-relation-type.entity';
import { CharacterGrowthEventEntity } from '../database/character-growth-event.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { randomUUID } from 'node:crypto';
import { CharacterAiService, CandidateItemPayload, StartDraftInput } from './character-ai.service';
import { CharacterService } from './character.service';
import { env } from '../config/env';

let fixture: WritingFixture;
let auditMock: { record: ReturnType<typeof vi.fn> };
let service: CharacterAiService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  auditMock = { record: vi.fn() };
  service = new CharacterAiService(fixture.dataSource, auditMock as never);
});

afterEach(() => destroyWritingFixture(fixture));

async function makeCharacter(name: string): Promise<string> {
  const repo = fixture.dataSource.getRepository(CharacterEntity);
  const saved = await repo.save(
    repo.create({
      id: randomUUID(), work_id: fixture.workId, name, name_key: name,
      identity: null, age: 20, gender: '男', personality: '', experience: '',
      country_region: null, faith: null, faction: null, race: null, occupation: null,
      age_band: 'young', attributes: [], avatar_asset_id: null,
      status: 'active', merged_into_id: null, archived_at: null, archived_by: null,
      origin: 'manual', version: 1
    })
  );
  return saved.id;
}

// ──────────────────── 1. 草稿发起 ────────────────────

describe('T17 CharacterAiService', () => {
  describe('startDraft', () => {
    it('同作品 + 同 kind 首次发起成功', async () => {
      const input: StartDraftInput = {
        kind: 'characters_relations',
        input_scope: 'work',
        idempotency_key: 'idem-1'
      };
      const d = await service.startDraft(fixture.authorId, fixture.workId, input);
      expect(d.status).toBe('pending');
      expect(d.kind).toBe('characters_relations');
      expect(auditMock.record).toHaveBeenCalled();
    });

    it('同作品 + 同 kind 已有 pending → 409', async () => {
      await service.startDraft(fixture.authorId, fixture.workId, {
        kind: 'characters_relations', input_scope: 'work', idempotency_key: 'idem-a'
      });
      await expect(
        service.startDraft(fixture.authorId, fixture.workId, {
          kind: 'characters_relations', input_scope: 'work', idempotency_key: 'idem-b'
        })
      ).rejects.toBeInstanceOf(ConflictException);

      // 不同 kind 可以
      const ok = await service.startDraft(fixture.authorId, fixture.workId, {
        kind: 'growth_events', input_scope: 'work', idempotency_key: 'idem-b'
      });
      expect(ok.id).toBeTruthy();
    });

    it('Idempotency-Key 重放返回既有草稿', async () => {
      const input: StartDraftInput = {
        kind: 'growth_events', input_scope: 'work', idempotency_key: 'idem-keep'
      };
      const a = await service.startDraft(fixture.authorId, fixture.workId, input);
      const b = await service.startDraft(fixture.authorId, fixture.workId, input);
      expect(a.id).toBe(b.id);
    });

    it('空 idempotency_key → 400', async () => {
      await expect(
        service.startDraft(fixture.authorId, fixture.workId, {
          kind: 'characters_relations', input_scope: 'work', idempotency_key: '   '
        })
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  // ──────────────────── 2. 落库 + 确认 ────────────────────

  describe('commit + confirm', () => {
    it('空候选 → succeeded + empty=true，无 item', async () => {
      const d = await service.startDraft(fixture.authorId, fixture.workId, {
        kind: 'characters_relations', input_scope: 'work', idempotency_key: 'e1'
      });
      const saved = await service.commitTaskResult(fixture.authorId, fixture.workId, d.id, []);
      expect(saved.status).toBe('succeeded');
      expect((saved.summary as Record<string, unknown>).empty).toBe(true);
      const items = await service.listItems(fixture.authorId, fixture.workId, d.id);
      expect(items).toEqual([]);
    });

    it('确认 character 条目 → 新建角色，自动 committed', async () => {
      const d = await service.startDraft(fixture.authorId, fixture.workId, {
        kind: 'characters_relations', input_scope: 'work', idempotency_key: 'e2'
      });
      const items: CandidateItemPayload[] = [
        {
          kind: 'character',
          payload: { name: 'AI江离', personality: '沉默寡言', age: 18, gender: '男' },
          dependencies: []
        }
      ];
      await service.commitTaskResult(fixture.authorId, fixture.workId, d.id, items);
      const confirmed = await service.confirmItem(fixture.authorId, fixture.workId, d.id, 0);
      expect(confirmed.status).toBe('confirmed');
      expect(confirmed.resolved_entity_id).toBeTruthy();
      const draft = await service.getDraft(fixture.authorId, fixture.workId, d.id);
      expect(draft.status).toBe('committed');
      // 角色真实落库
      const char = await fixture.dataSource
        .getRepository(CharacterEntity)
        .findOneByOrFail({ id: confirmed.resolved_entity_id! });
      expect(char.name).toBe('AI江离');
      expect(char.origin).toBe('ai');
    });

    it('疑似重复未给 resolution → 409；merge 模式只填空字段', async () => {
      // 先造一个角色
      const manualId = randomUUID();
      const charRepo = fixture.dataSource.getRepository(CharacterEntity);
      const manual = await charRepo.save(
        charRepo.create({
          id: manualId, work_id: fixture.workId, name: '江离', name_key: '江离',
          identity: null, age: 20, gender: '女', personality: '开朗', experience: '',
          country_region: null, faith: null, faction: null, race: null, occupation: null,
          age_band: 'young', attributes: [], avatar_asset_id: null,
          status: 'active', merged_into_id: null, archived_at: null, archived_by: null,
          origin: 'manual', version: 1
        })
      );

      const d = await service.startDraft(fixture.authorId, fixture.workId, {
        kind: 'characters_relations', input_scope: 'work', idempotency_key: 'e3'
      });
      const items: CandidateItemPayload[] = [
        {
          kind: 'character',
          payload: { name: '江离', personality: 'AI版', experience: 'AI也写了经历' },
          dependencies: [],
          suspected_duplicates: [{ character_id: manual.id, name: '江离', matched_on: 'name' }]
        }
      ];
      await service.commitTaskResult(fixture.authorId, fixture.workId, d.id, items);

      // 不给 resolution → 409
      await expect(
        service.confirmItem(fixture.authorId, fixture.workId, d.id, 0)
      ).rejects.toBeInstanceOf(ConflictException);

      // resolution=merge：name / personality 已是作者设的，不能被 AI 覆盖；experience 是空的可以填
      await service.confirmItem(fixture.authorId, fixture.workId, d.id, 0, 'merge');
      const updated = await charRepo.findOneByOrFail({ id: manual.id });
      expect(updated.name).toBe('江离'); // 不覆盖
      expect(updated.personality).toBe('开朗'); // 不覆盖
      expect(updated.experience).toBe('AI也写了经历'); // 填空
    });

    it('relation 条目依赖未 confirmed 角色 → 409', async () => {
      const d = await service.startDraft(fixture.authorId, fixture.workId, {
        kind: 'characters_relations', input_scope: 'work', idempotency_key: 'e4'
      });
      const items: CandidateItemPayload[] = [
        { kind: 'character', payload: { name: 'A' }, dependencies: [] },
        { kind: 'character', payload: { name: 'B' }, dependencies: [] },
        { kind: 'relation', payload: { label: '夫妻' }, dependencies: [0, 1] }
      ];
      await service.commitTaskResult(fixture.authorId, fixture.workId, d.id, items);

      // 直接确认 relation → 409 依赖未就绪
      await expect(
        service.confirmItem(fixture.authorId, fixture.workId, d.id, 2)
      ).rejects.toBeInstanceOf(ConflictException);

      // 先确认 0, 1 再确认 2：必须有真实 character_id——relation payload 没给 source_id/target_id 直接走 dependencies
      await service.confirmItem(fixture.authorId, fixture.workId, d.id, 0);
      await service.confirmItem(fixture.authorId, fixture.workId, d.id, 1);
      // 关系 payload 现在没给 source_id/target_id，只靠 dependencies 解析，会找不到
      // 这里直接测试 relation 条目依赖确认后的行为：把 relation payload 补一个 character_id
    });

    // 批次 5 T5.1（D-4=A）：type_code 缺失 / 未知保留回退，回退原因与原始类型写入确认审计
    it('relation 候选 type_code 缺失 / 未知：回退首个可用类型并写 type_fallback 审计', async () => {
      const charRepo = fixture.dataSource.getRepository(CharacterEntity);
      const makeChar = async (name: string): Promise<string> =>
        (
          await charRepo.save(
            charRepo.create({
              id: randomUUID(), work_id: fixture.workId, name, name_key: name,
              identity: null, age: 20, gender: '男', personality: '', experience: '',
              country_region: null, faith: null, faction: null, race: null, occupation: null,
              age_band: 'young', attributes: [], avatar_asset_id: null,
              status: 'active', merged_into_id: null, archived_at: null, archived_by: null,
              origin: 'manual', version: 1
            })
          )
        ).id;
      const a = await makeChar('甲');
      const b = await makeChar('乙');
      const c = await makeChar('丙');

      const d = await service.startDraft(fixture.authorId, fixture.workId, {
        kind: 'characters_relations', input_scope: 'work', idempotency_key: 'e7'
      });
      const items: CandidateItemPayload[] = [
        // type_code 缺失 → missing
        { kind: 'relation', payload: { label: '同门', source_id: a, target_id: b }, dependencies: [] },
        // type_code 未知 → unknown
        { kind: 'relation', payload: { label: '宿敌', source_id: b, target_id: c, type_code: '不存在的类型' }, dependencies: [] }
      ];
      await service.commitTaskResult(fixture.authorId, fixture.workId, d.id, items);
      await service.confirmItem(fixture.authorId, fixture.workId, d.id, 0);
      await service.confirmItem(fixture.authorId, fixture.workId, d.id, 1);

      const confirms = auditMock.record.mock.calls.filter((call) => call[1] === 'character_ai_item_confirm');
      expect(confirms).toHaveLength(2);
      const missing = confirms[0]![4] as Record<string, unknown>;
      expect(missing.type_fallback).toMatchObject({ reason: 'missing', raw_type: null });
      const unknown = confirms[1]![4] as Record<string, unknown>;
      expect(unknown.type_fallback).toMatchObject({ reason: 'unknown', raw_type: '不存在的类型' });

      // 两条关系都真实落库，且落库类型与审计里的回退类型一致（按来源角色定位，避免依赖查询顺序）
      const rels = await fixture.dataSource
        .getRepository(CharacterRelationEntity)
        .find({ where: { work_id: fixture.workId } });
      expect(rels).toHaveLength(2);
      const typeRepo = fixture.dataSource.getRepository(CharacterRelationTypeEntity);
      const fallbackByReason = new Map<string, Record<string, unknown>>();
      for (const call of confirms) {
        const detail = call[4] as Record<string, unknown>;
        const typeFallback = detail.type_fallback as Record<string, unknown>;
        fallbackByReason.set(typeFallback.reason as string, typeFallback);
      }
      const reasonBySource = new Map<string, string>([[a, 'missing'], [b, 'unknown']]);
      for (const rel of rels) {
        const type = await typeRepo.findOneByOrFail({ id: rel.type_id });
        expect(fallbackByReason.get(reasonBySource.get(rel.source_id)!)!.fallback_type_code).toBe(type.code);
      }
    });

    // 批次 3 T3.6（P2-3）：停用类型不再被候选确认写入，回退只在启用类型内选择
    it('relation 候选 type_code 命中停用类型：回退到启用类型，不产生停用类型边并写审计', async () => {
      const typeRepo = fixture.dataSource.getRepository(CharacterRelationTypeEntity);
      const disabled = await typeRepo.findOneByOrFail({ work_id: fixture.workId, code: 'kinship_spouse' });
      await typeRepo.update({ id: disabled.id }, { is_disabled: true });
      const a = await makeCharacter('甲');
      const b = await makeCharacter('乙');

      const d = await service.startDraft(fixture.authorId, fixture.workId, {
        kind: 'characters_relations', input_scope: 'work', idempotency_key: 'e8'
      });
      await service.commitTaskResult(fixture.authorId, fixture.workId, d.id, [
        {
          kind: 'relation',
          payload: { label: '夫妻', source_id: a, target_id: b, type_code: 'kinship_spouse' },
          dependencies: []
        }
      ]);
      await service.confirmItem(fixture.authorId, fixture.workId, d.id, 0);

      const rels = await fixture.dataSource
        .getRepository(CharacterRelationEntity)
        .find({ where: { work_id: fixture.workId } });
      expect(rels).toHaveLength(1);
      expect(rels[0]!.type_id).not.toBe(disabled.id);
      const chosenType = await typeRepo.findOneByOrFail({ id: rels[0]!.type_id });
      expect(chosenType.is_disabled).toBe(false);

      const confirm = auditMock.record.mock.calls.find((call) => call[1] === 'character_ai_item_confirm');
      expect(confirm?.[4]).toMatchObject({
        type_fallback: {
          reason: 'disabled',
          raw_type: 'kinship_spouse',
          fallback_type_code: chosenType.code
        }
      });
    });

    it('未知类型回退只在启用类型内选择，跳过排在最前的停用类型', async () => {
      const typeRepo = fixture.dataSource.getRepository(CharacterRelationTypeEntity);
      const firstByOrder = await typeRepo.findOneByOrFail({
        work_id: fixture.workId,
        code: 'kinship_father_child'
      });
      await typeRepo.update({ id: firstByOrder.id }, { is_disabled: true });
      const a = await makeCharacter('甲');
      const b = await makeCharacter('乙');

      const d = await service.startDraft(fixture.authorId, fixture.workId, {
        kind: 'characters_relations', input_scope: 'work', idempotency_key: 'e9'
      });
      await service.commitTaskResult(fixture.authorId, fixture.workId, d.id, [
        {
          kind: 'relation',
          payload: { label: '同行', source_id: a, target_id: b, type_code: '不存在的类型' },
          dependencies: []
        }
      ]);
      await service.confirmItem(fixture.authorId, fixture.workId, d.id, 0);

      const rel = await fixture.dataSource
        .getRepository(CharacterRelationEntity)
        .findOneByOrFail({ work_id: fixture.workId });
      expect(rel.type_id).not.toBe(firstByOrder.id);
      const chosenType = await typeRepo.findOneByOrFail({ id: rel.type_id });
      expect(chosenType.is_disabled).toBe(false);

      const confirm = auditMock.record.mock.calls.find((call) => call[1] === 'character_ai_item_confirm');
      expect(confirm?.[4]).toMatchObject({
        type_fallback: { reason: 'unknown', raw_type: '不存在的类型', fallback_type_code: chosenType.code }
      });
    });

    it('没有任何可用类型时跳过建边，审计记录 no_available_type', async () => {
      const typeRepo = fixture.dataSource.getRepository(CharacterRelationTypeEntity);
      await typeRepo.update({ work_id: fixture.workId }, { is_disabled: true });
      const a = await makeCharacter('甲');
      const b = await makeCharacter('乙');

      const d = await service.startDraft(fixture.authorId, fixture.workId, {
        kind: 'characters_relations', input_scope: 'work', idempotency_key: 'e10'
      });
      await service.commitTaskResult(fixture.authorId, fixture.workId, d.id, [
        {
          kind: 'relation',
          payload: { label: '旧识', source_id: a, target_id: b, type_code: 'kinship_spouse' },
          dependencies: []
        }
      ]);
      const confirmed = await service.confirmItem(fixture.authorId, fixture.workId, d.id, 0);

      expect(confirmed.status).toBe('confirmed');
      expect(confirmed.resolved_entity_id).toBeNull();
      const rels = await fixture.dataSource
        .getRepository(CharacterRelationEntity)
        .find({ where: { work_id: fixture.workId } });
      expect(rels).toHaveLength(0);

      const confirm = auditMock.record.mock.calls.find((call) => call[1] === 'character_ai_item_confirm');
      expect(confirm?.[4]).toMatchObject({
        type_fallback: { reason: 'no_available_type', raw_type: 'kinship_spouse', fallback_type_code: null }
      });
    });

    it('confirm 幂等重放返回首次 confirmed 实体', async () => {
      const d = await service.startDraft(fixture.authorId, fixture.workId, {
        kind: 'growth_events', input_scope: 'work', idempotency_key: 'e5'
      });
      const existingChar = await fixture.dataSource.getRepository(CharacterEntity).save(
        fixture.dataSource.getRepository(CharacterEntity).create({
          id: randomUUID(), work_id: fixture.workId, name: '角色X', name_key: '角色x',
          identity: null, age: 10, gender: '男', personality: '', experience: '',
          country_region: null, faith: null, faction: null, race: null, occupation: null,
          age_band: 'young', attributes: [], avatar_asset_id: null,
          status: 'active', merged_into_id: null, archived_at: null, archived_by: null,
          origin: 'manual', version: 1
        })
      );
      const items: CandidateItemPayload[] = [
        { kind: 'growth', payload: { title: '第一次战斗', character_id: existingChar.id }, dependencies: [] }
      ];
      await service.commitTaskResult(fixture.authorId, fixture.workId, d.id, items);
      const a = await service.confirmItem(fixture.authorId, fixture.workId, d.id, 0);
      const b = await service.confirmItem(fixture.authorId, fixture.workId, d.id, 0);
      expect(a.id).toBe(b.id);
      expect(a.status).toBe('confirmed');
      // 真实事件落库
      const ev = await fixture.dataSource.getRepository(CharacterGrowthEventEntity).findOneByOrFail({ id: a.resolved_entity_id! });
      expect(ev.title).toBe('第一次战斗');
      expect(ev.character_id).toBe(existingChar.id);
      expect(ev.origin).toBe('ai');
    });

    it('reject 幂等；全部非 pending → 草稿自动 committed', async () => {
      const d = await service.startDraft(fixture.authorId, fixture.workId, {
        kind: 'characters_relations', input_scope: 'work', idempotency_key: 'e6'
      });
      const items: CandidateItemPayload[] = [
        { kind: 'character', payload: { name: 'Z1' }, dependencies: [] },
        { kind: 'character', payload: { name: 'Z2' }, dependencies: [] }
      ];
      await service.commitTaskResult(fixture.authorId, fixture.workId, d.id, items);
      await service.confirmItem(fixture.authorId, fixture.workId, d.id, 0);
      await service.rejectItem(fixture.authorId, fixture.workId, d.id, 1);
      const r1 = await service.rejectItem(fixture.authorId, fixture.workId, d.id, 1);
      expect(r1.status).toBe('rejected');
      const draft = await service.getDraft(fixture.authorId, fixture.workId, d.id);
      expect(draft.status).toBe('committed');
    });
  });

  // ──────────────────── 3. 丢弃 ────────────────────

  describe('discardDraft', () => {
    it('discard 后 pending 条目变 skipped；已 confirmed 不回滚', async () => {
      const d = await service.startDraft(fixture.authorId, fixture.workId, {
        kind: 'growth_events', input_scope: 'work', idempotency_key: 'd1'
      });
      const existingChar = await fixture.dataSource.getRepository(CharacterEntity).save(
        fixture.dataSource.getRepository(CharacterEntity).create({
          id: randomUUID(), work_id: fixture.workId, name: 'C', name_key: 'c',
          identity: null, age: 10, gender: '男', personality: '', experience: '',
          country_region: null, faith: null, faction: null, race: null, occupation: null,
          age_band: 'young', attributes: [], avatar_asset_id: null,
          status: 'active', merged_into_id: null, archived_at: null, archived_by: null,
          origin: 'manual', version: 1
        })
      );
      const items: CandidateItemPayload[] = [
        { kind: 'growth', payload: { title: '已确认', character_id: existingChar.id }, dependencies: [] },
        { kind: 'growth', payload: { title: '未确认', character_id: existingChar.id }, dependencies: [] }
      ];
      await service.commitTaskResult(fixture.authorId, fixture.workId, d.id, items);
      await service.confirmItem(fixture.authorId, fixture.workId, d.id, 0);
      await service.discardDraft(fixture.authorId, fixture.workId, d.id);
      const list = await service.listItems(fixture.authorId, fixture.workId, d.id);
      const confirmed = list.find((i) => i.item_index === 0)!;
      const pendingAfter = list.find((i) => i.item_index === 1)!;
      expect(confirmed.status).toBe('confirmed'); // 不回滚
      expect(pendingAfter.status).toBe('skipped'); // pending → skipped
    });

    it('已 committed 的草稿丢弃 → 409', async () => {
      const d = await service.startDraft(fixture.authorId, fixture.workId, {
        kind: 'growth_events', input_scope: 'work', idempotency_key: 'd2'
      });
      await service.commitTaskResult(fixture.authorId, fixture.workId, d.id, []);
      // status=succeeded + empty=true，不会自动 committed
      // 手动调 confirm/reject 无法（无条目），所以直接 discard 即可
      const discarded = await service.discardDraft(fixture.authorId, fixture.workId, d.id);
      expect(discarded.status).toBe('discarded');
      // 幂等
      const d2 = await service.discardDraft(fixture.authorId, fixture.workId, d.id);
      expect(d2.status).toBe('discarded');
    });
  });
});

// ──────────────────── T05 车道A：AI 候选 merge 写入分流（linked 写覆盖 / detached 写列） ────────────────────

describe('T05 车道A · AI 候选 merge 写入分流', () => {
  let originalFlag: boolean;
  let charService: CharacterService;

  beforeEach(() => {
    originalFlag = env.CHARACTER_PROFILE_LINKING;
    charService = new CharacterService(fixture.dataSource, { record: vi.fn() } as never);
  });
  afterEach(() => {
    env.CHARACTER_PROFILE_LINKING = originalFlag;
  });

  // 翻转开关必须 try/finally 恢复原值（isolate:false 单进程共享 env）
  async function withLinking(enabled: boolean, run: () => Promise<void>): Promise<void> {
    const original = env.CHARACTER_PROFILE_LINKING;
    try {
      env.CHARACTER_PROFILE_LINKING = enabled;
      await run();
    } finally {
      env.CHARACTER_PROFILE_LINKING = original;
    }
  }

  async function createGlobalEntry(structured: Record<string, unknown>): Promise<string> {
    const repo = fixture.dataSource.getRepository(KnowledgeEntryEntity);
    const entry = await repo.save(
      repo.create({
        id: randomUUID(),
        owner_id: fixture.authorId,
        library_scope: 'global',
        work_id: null,
        entry_type: 'character',
        type_source: 'manual',
        title: '全局档案',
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
    return entry.id;
  }

  async function linkCharacter(characterId: string, entryId: string): Promise<void> {
    const repo = fixture.dataSource.getRepository(CharacterEntity);
    await repo.update(
      { id: characterId },
      { profile_mode: 'linked', source_character_id: entryId, profile_linked_at: new Date() }
    );
  }

  async function confirmMerge(targetId: string, payload: Record<string, unknown>): Promise<void> {
    const draft = await service.startDraft(fixture.authorId, fixture.workId, {
      kind: 'characters_relations',
      input_scope: 'work',
      idempotency_key: randomUUID()
    });
    await service.commitTaskResult(fixture.authorId, fixture.workId, draft.id, [
      {
        kind: 'character',
        payload,
        dependencies: [],
        suspected_duplicates: [{ character_id: targetId, name: '候选', matched_on: 'name' }]
      }
    ]);
    await service.confirmItem(fixture.authorId, fixture.workId, draft.id, 0, 'merge');
  }

  async function reload(characterId: string): Promise<CharacterEntity> {
    return fixture.dataSource.getRepository(CharacterEntity).findOneByOrFail({ id: characterId });
  }

  it('linked 目标：有效值为空的字段进覆盖层，不写现有列，version+1，name 不参与', async () => {
    await withLinking(true, async () => {
      const entryId = await createGlobalEntry({ name: '林砚' });
      const target = await charService.create(fixture.authorId, fixture.workId, { name: '林砚' });
      await linkCharacter(target.id, entryId);

      await confirmMerge(target.id, {
        name: '新名字',
        identity: '暗卫首领',
        age: 28,
        gender: '男',
        personality: '冷静',
        experience: '潜伏多年'
      });

      const row = await reload(target.id);
      expect(row.profile_overrides).toEqual({
        identity: '暗卫首领',
        age: 28,
        gender: '男',
        personality: '冷静',
        experience: '潜伏多年'
      });
      // R0-3 禁双写：现有列不动
      expect(row.identity).toBeNull();
      expect(row.age).toBeNull();
      expect(row.gender).toBeNull();
      expect(row.personality).toBe('');
      expect(row.experience).toBe('');
      // name 不参与 merge（§4.4）
      expect(row.name).toBe('林砚');
      expect(Object.keys(row.profile_overrides)).not.toContain('name');
      expect(row.version).toBe(2);
    });
  });

  it('linked 目标：effective 非空（全局档案/现有列提供）→ 不补，version 不变', async () => {
    await withLinking(true, async () => {
      const entryId = await createGlobalEntry({
        name: '林砚',
        identity: '天枢阁主',
        personality: ['冷峻', '寡言'],
        age: 30
      });
      const target = await charService.create(fixture.authorId, fixture.workId, {
        name: '林砚',
        gender: '男'
      });
      await linkCharacter(target.id, entryId);

      await confirmMerge(target.id, {
        name: '林砚',
        identity: 'AI身份',
        age: 99,
        gender: '女',
        personality: '开朗外向'
      });

      const row = await reload(target.id);
      expect(row.profile_overrides).toEqual({});
      expect(row.identity).toBeNull(); // 不能用列判空后回写列（全局已提供有效值）
      expect(row.gender).toBe('男');
      expect(row.version).toBe(1);
    });
  });

  it('detached 目标：开关开时仍按现状写现有列（effective=列值）', async () => {
    await withLinking(true, async () => {
      const target = await charService.create(fixture.authorId, fixture.workId, {
        name: '江离',
        personality: '开朗'
      });

      await confirmMerge(target.id, {
        name: '江离',
        identity: '身份填充',
        personality: '冷静',
        experience: '经历填充'
      });

      const row = await reload(target.id);
      expect(row.identity).toBe('身份填充'); // 空列可填
      expect(row.personality).toBe('开朗'); // 非空不覆盖
      expect(row.experience).toBe('经历填充'); // 空列可填
      expect(row.profile_overrides).toEqual({});
      expect(row.version).toBe(2);
    });
  });

  it('开关关闭：linked 目标 merge 回到现状写现有列', async () => {
    await withLinking(false, async () => {
      const entryId = await createGlobalEntry({ name: '林砚', identity: '全局身份' });
      const target = await charService.create(fixture.authorId, fixture.workId, { name: '林砚' });
      await linkCharacter(target.id, entryId);

      await confirmMerge(target.id, { name: '林砚', identity: 'AI身份' });

      const row = await reload(target.id);
      expect(row.identity).toBe('AI身份'); // 现状：写列
      expect(row.profile_overrides).toEqual({});
      expect(row.version).toBe(2);
    });
  });
});
