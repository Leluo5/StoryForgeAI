import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { CharacterEntity } from '../database/character.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { CharacterRelationTypeEntity } from '../database/character-relation-type.entity';
import { CharacterMapTaskHandler } from './character-map.handler';
import {
  CHARACTER_MAP_MODEL_PROVIDER,
  MockCharacterMapModelProvider,
  type CharacterMapModelContext,
  type CharacterMapModelProvider,
  type CharacterMapOutput
} from './character-map.model';
import { computePairKey } from './character-candidate.normalize';

let fixture: WritingFixture;
let auditMock: { record: ReturnType<typeof vi.fn> };
let handler: CharacterMapTaskHandler;

beforeEach(async () => {
  fixture = await createWritingFixture();
  auditMock = { record: vi.fn() };
});

afterEach(() => destroyWritingFixture(fixture));

async function quickChar(
  name: string,
  opts: { status?: CharacterEntity['status']; mergedIntoId?: string } = {}
): Promise<string> {
  const repo = fixture.dataSource.getRepository(CharacterEntity);
  const e = repo.create({
    id: require('node:crypto').randomUUID(),
    work_id: fixture.workId,
    name, name_key: name.toLowerCase(),
    identity: null, age: 20, gender: '男',
    personality: '', experience: '', country_region: null, faith: null,
    faction: null, race: null, occupation: null, age_band: 'young',
    attributes: [], avatar_asset_id: null,
    status: opts.status ?? 'active',
    merged_into_id: opts.mergedIntoId ?? null,
    archived_at: null, archived_by: null,
    origin: 'manual', version: 1
  });
  return (await repo.save(e)).id;
}

async function findTypeByCode(code: string): Promise<CharacterRelationTypeEntity> {
  return fixture.dataSource
    .getRepository(CharacterRelationTypeEntity)
    .findOneByOrFail({ work_id: fixture.workId, code });
}

function makeHandler(model: CharacterMapModelProvider): CharacterMapTaskHandler {
  return new CharacterMapTaskHandler(fixture.dataSource, auditMock as never, model);
}

const ctx = {
  taskId: 't-1',
  authorId: 'a-1',
  workId: 'w-1',
  tool: 'character_map_generate',
  inputSummary: {}
};

describe('CharacterMapTaskHandler', () => {
  it('角色 < 2：不调用 LLM，返回空结果', async () => {
    const model = new MockCharacterMapModelProvider();
    const spy = vi.spyOn(model, 'generateCharacterMap');
    const h = makeHandler(model);
    await quickChar('独行者');
    const result = await h.handle({ ...ctx, authorId: fixture.authorId, workId: fixture.workId });
    expect(spy).not.toHaveBeenCalled();
    expect(result.relations_considered).toBe(0);
    expect(result.relations_created).toBe(0);
  });

  it('缺失对端角色：跳过该边不报错；有效边正常落库 origin=ai', async () => {
    const a = await quickChar('甲');
    const b = await quickChar('乙');
    const type = await findTypeByCode('kinship_spouse');
    const output: CharacterMapOutput = {
      relations: [
        { from: '甲', to: '不存在的角色', relation_type: 'kinship_spouse' }, // 缺失对端 → 跳过
        { from: '甲', to: '乙', relation_type: 'kinship_spouse' } // 有效 → 落库
      ]
    };
    const model = new MockCharacterMapModelProvider({ output });
    const h = makeHandler(model);
    const result = await h.handle({ ...ctx, authorId: fixture.authorId, workId: fixture.workId });
    expect(result.relations_considered).toBe(2);
    expect(result.relations_skipped_missing_char).toBe(1);
    expect(result.relations_created).toBe(1);

    const saved = await fixture.dataSource.getRepository(CharacterRelationEntity).find({
      where: { work_id: fixture.workId }
    });
    expect(saved).toHaveLength(1);
    expect(saved[0]!.origin).toBe('ai');
    expect(saved[0]!.source_id).toBe(a);
    expect(saved[0]!.target_id).toBe(b);
    expect(saved[0]!.type_id).toBe(type.id);
  });

  it('自环跳过；无向重复跳过（A-B 与 B-A 同类型只落一条）', async () => {
    const a = await quickChar('甲');
    const b = await quickChar('乙');
    await quickChar('丙');
    const output: CharacterMapOutput = {
      relations: [
        { from: '甲', to: '甲', relation_type: 'kinship_spouse' }, // 自环 → 跳过
        { from: '甲', to: '乙', relation_type: 'kinship_spouse' }, // 落库
        { from: '乙', to: '甲', relation_type: 'kinship_spouse' } // 无向重复 → 跳过
      ]
    };
    const h = makeHandler(new MockCharacterMapModelProvider({ output }));
    const result = await h.handle({ ...ctx, authorId: fixture.authorId, workId: fixture.workId });
    expect(result.relations_skipped_self).toBe(1);
    expect(result.relations_skipped_dup).toBe(1);
    expect(result.relations_created).toBe(1);
  });

  it('类型归一：code 精确匹配；label 匹配；匹配不到 fallback 第一个类型', async () => {
    const a = await quickChar('甲');
    const b = await quickChar('乙');
    const c = await quickChar('丙');
    const output: CharacterMapOutput = {
      relations: [
        { from: '甲', to: '乙', relation_type: 'kinship_spouse' }, // code 精确
        { from: '乙', to: '丙', relation_type: '夫妻' }, // label 匹配
        { from: '甲', to: '丙', relation_type: '完全不存在的类型' } // fallback 第一个
      ]
    };
    const h = makeHandler(new MockCharacterMapModelProvider({ output }));
    const result = await h.handle({ ...ctx, authorId: fixture.authorId, workId: fixture.workId });
    expect(result.relations_created).toBe(3);

    const spouse = await findTypeByCode('kinship_spouse');
    const allTypes = await fixture.dataSource.getRepository(CharacterRelationTypeEntity).find({
      where: { work_id: fixture.workId },
      order: { sort_order: 'ASC' }
    });
    const fallbackType = allTypes[0]!;
    const repo = fixture.dataSource.getRepository(CharacterRelationEntity);

    // 事务内 created_at 相同，排序不稳定；改用 source/target 精确定位每条边
    const relAB = await repo.findOneByOrFail({ work_id: fixture.workId, source_id: a, target_id: b });
    expect(relAB.type_id).toBe(spouse.id); // code 精确

    const relBC = await repo.findOneByOrFail({ work_id: fixture.workId, source_id: b, target_id: c });
    expect(relBC.type_id).toBe(spouse.id); // label 匹配 → kinship_spouse

    const relAC = await repo.findOneByOrFail({ work_id: fixture.workId, source_id: a, target_id: c });
    expect(relAC.type_id).toBe(fallbackType.id); // fallback 第一个（sort_order 最小）
  });

  it('LLM 失败：向上抛 CharacterMapModelError（retryable），不落库', async () => {
    await quickChar('甲');
    await quickChar('乙');
    const h = makeHandler(new MockCharacterMapModelProvider({ fail: true }));
    await expect(h.handle({ ...ctx, authorId: fixture.authorId, workId: fixture.workId }))
      .rejects.toMatchObject({ retryable: true });
    const saved = await fixture.dataSource.getRepository(CharacterRelationEntity).find({
      where: { work_id: fixture.workId }
    });
    expect(saved).toHaveLength(0);
  });

  it('归档角色不参与建图（status!=active 不计入输入）', async () => {
    const a = await quickChar('甲');
    await quickChar('乙', { status: 'merged', mergedIntoId: a }); // 非 active（合并入甲），不参与建图
    const model = new MockCharacterMapModelProvider();
    const spy = vi.spyOn(model, 'generateCharacterMap');
    const h = makeHandler(model);
    const result = await h.handle({ ...ctx, authorId: fixture.authorId, workId: fixture.workId });
    // 仅 1 个 active 角色 < 2 → 空结果
    expect(spy).not.toHaveBeenCalled();
    expect(result.relations_created).toBe(0);
  });

  it('failDraft 为 best-effort 空实现（建图直接落库，无草稿可标）', async () => {
    const h = makeHandler(new MockCharacterMapModelProvider());
    await expect(h.failDraft(ctx as never, {})).resolves.toBeUndefined();
  });

  it('模型上下文带上关系类型与已有版图摘要（已有边按角色名 + 类型 label 摘要）', async () => {    const a = await quickChar('甲');
    const b = await quickChar('乙');
    await quickChar('丙');
    const spouse = await findTypeByCode('kinship_spouse');
    const relRepo = fixture.dataSource.getRepository(CharacterRelationEntity);
    await relRepo.save(
      relRepo.create({
        id: require('node:crypto').randomUUID(),
        work_id: fixture.workId,
        source_id: a,
        target_id: b,
        type_id: spouse.id,
        directed: spouse.directed,
        pair_key: computePairKey(a, b),
        label: spouse.label,
        reverse_label: spouse.reverse_label,
        color: '#FF6B6B',
        line_style: 'solid',
        tag: spouse.label,
        origin: 'manual'
      })
    );

    const contexts: CharacterMapModelContext[] = [];
    const h = makeHandler({
      generateCharacterMap: async (context) => {
        contexts.push(context);
        return { relations: [] };
      }
    });
    await h.handle({ ...ctx, authorId: fixture.authorId, workId: fixture.workId });

    expect(contexts).toHaveLength(1);
    const captured = contexts[0]!;
    expect(captured.characters).toHaveLength(3);
    expect(captured.characters.map((c) => c.name)).toEqual(
      expect.arrayContaining(['甲', '乙', '丙'])
    );
    expect(captured.relationTypes?.map((t) => t.code)).toContain('kinship_spouse');
    expect(captured.existingRelations).toEqual([
      { source_name: '甲', target_name: '乙', relation_type: '夫妻' }
    ]);
  });

  // 批次 3 T3.4：停用类型不进 AI 建图清单，命中停用 code 按 D-4=A 回退到第一个可用类型
  it('停用类型不进模型类型清单，模型输出停用 code 时回退到第一个可用类型', async () => {
    const a = await quickChar('甲');
    const b = await quickChar('乙');
    const disabled = await findTypeByCode('kinship_spouse');
    await fixture.dataSource
      .getRepository(CharacterRelationTypeEntity)
      .update({ id: disabled.id }, { is_disabled: true });

    const enabledTypes = await fixture.dataSource.getRepository(CharacterRelationTypeEntity).find({
      where: { work_id: fixture.workId },
      order: { sort_order: 'ASC' }
    });
    const fallback = enabledTypes.find((t) => !t.is_disabled)!;

    const contexts: CharacterMapModelContext[] = [];
    const output: CharacterMapOutput = {
      relations: [{ from: '甲', to: '乙', relation_type: 'kinship_spouse' }]
    };
    const h = makeHandler({
      generateCharacterMap: async (context) => {
        contexts.push(context);
        return output;
      }
    });
    const result = await h.handle({ ...ctx, authorId: fixture.authorId, workId: fixture.workId });

    const codes = contexts[0]!.relationTypes?.map((t) => t.code) ?? [];
    expect(codes).not.toContain('kinship_spouse');
    expect(codes).toContain(fallback.code);

    expect(result.relations_created).toBe(1);
    const saved = await fixture.dataSource
      .getRepository(CharacterRelationEntity)
      .findOneByOrFail({ work_id: fixture.workId, source_id: a, target_id: b });
    expect(saved.type_id).toBe(fallback.id);
  });

  it('既有关系建在停用类型上时仍作为已有边摘要提供给模型', async () => {
    const a = await quickChar('甲');
    const b = await quickChar('乙');
    const spouse = await findTypeByCode('kinship_spouse');
    const relRepo = fixture.dataSource.getRepository(CharacterRelationEntity);
    await relRepo.save(
      relRepo.create({
        id: require('node:crypto').randomUUID(),
        work_id: fixture.workId,
        source_id: a,
        target_id: b,
        type_id: spouse.id,
        directed: spouse.directed,
        pair_key: computePairKey(a, b),
        label: spouse.label,
        reverse_label: spouse.reverse_label,
        color: '#FF6B6B',
        line_style: 'solid',
        tag: spouse.label,
        origin: 'manual'
      })
    );
    await fixture.dataSource
      .getRepository(CharacterRelationTypeEntity)
      .update({ id: spouse.id }, { is_disabled: true });

    const contexts: CharacterMapModelContext[] = [];
    const h = makeHandler({
      generateCharacterMap: async (context) => {
        contexts.push(context);
        return { relations: [] };
      }
    });
    await h.handle({ ...ctx, authorId: fixture.authorId, workId: fixture.workId });

    expect(contexts[0]!.existingRelations).toEqual([
      { source_name: '甲', target_name: '乙', relation_type: '夫妻' }
    ]);
  });

  // 批次 5 T5.1（D-4=A）：未知类型回退保留计数与原始类型样本，并写入建图审计
  it('未知类型回退：计数与原始类型样本写入结果与审计（样本去重保序）', async () => {
    await quickChar('甲');
    await quickChar('乙');
    await quickChar('丙');
    const output: CharacterMapOutput = {
      relations: [
        { from: '甲', to: '乙', relation_type: '莫须有' },
        { from: '乙', to: '丙', relation_type: '莫须有' }, // 同一样本去重
        { from: '甲', to: '丙', relation_type: '另一个未知' }
      ]
    };
    const h = makeHandler(new MockCharacterMapModelProvider({ output }));
    const result = await h.handle({ ...ctx, authorId: fixture.authorId, workId: fixture.workId });

    expect(result.relations_created).toBe(3);
    expect(result.relations_skipped_unknown_type).toBe(0);
    expect(result.type_fallbacks).toEqual({
      count: 3,
      samples: ['莫须有', '另一个未知']
    });
    expect(result.input_truncated).toBe(false);

    const detail = auditMock.record.mock.calls[0]![4] as Record<string, unknown>;
    expect(detail.type_fallbacks).toEqual({ count: 3, samples: ['莫须有', '另一个未知'] });
    // 无截断不入审计
    expect(detail).not.toHaveProperty('input_truncated');
  });

  it('类型全部命中时无回退：type_fallbacks 不出现（结果与审计同为空）', async () => {
    await quickChar('甲');
    await quickChar('乙');
    const output: CharacterMapOutput = {
      relations: [{ from: '甲', to: '乙', relation_type: 'kinship_spouse' }]
    };
    const h = makeHandler(new MockCharacterMapModelProvider({ output }));
    const result = await h.handle({ ...ctx, authorId: fixture.authorId, workId: fixture.workId });

    expect(result.relations_created).toBe(1);
    expect(result.type_fallbacks).toBeUndefined();
    const detail = auditMock.record.mock.calls[0]![4] as Record<string, unknown>;
    expect(detail).not.toHaveProperty('type_fallbacks');
  });

  // 模型配置中心 P3b：建图链路 cURL 运行时适配
  const curlSummary = {
    model_resolution: {
      model_catalog_id: 'catalog-curl-1',
      connection_type: 'curl_openai_chat'
    }
  };
  const okCurlResponse = (content: string) =>
    new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });

  it('P3b：cURL 条目解密失败时 fail-open 回落既有 Provider（不抛错）', async () => {
    await quickChar('甲');
    await quickChar('乙');
    const model = new MockCharacterMapModelProvider({ output: { relations: [] } });
    const spy = vi.spyOn(model, 'generateCharacterMap');
    const connectionService = {
      getConnectionTemplate: vi.fn(async (_authorId: string, _catalogId: string) => {
        throw new Error('cURL 模板解密失败（密钥版本不在当前密钥环中）');
      })
    };
    const h = new CharacterMapTaskHandler(
      fixture.dataSource,
      auditMock as never,
      model,
      undefined,
      connectionService as never
    );
    const result = await h.handle({
      ...ctx,
      authorId: fixture.authorId,
      workId: fixture.workId,
      inputSummary: curlSummary
    });
    expect(result.relations_considered).toBe(0);
    expect(connectionService.getConnectionTemplate.mock.calls[0]![1]).toBe('catalog-curl-1');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('P3b：cURL 条目逐请求构造 cURL 客户端执行（请求体携带模板鉴权与动态 model）', async () => {
    await quickChar('甲');
    await quickChar('乙');
    const raw = JSON.stringify({
      relations: [{ from: '甲', to: '乙', relation_type: 'kinship_spouse' }]
    });
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => okCurlResponse(raw));
    vi.stubGlobal('fetch', fetcher);
    const connectionService = {
      getConnectionTemplate: vi.fn(async () => ({
        id: 'conn-1',
        template: JSON.stringify({
          type: 'curl_openai_chat',
          protocol_version: 1,
          method: 'POST',
          url: 'https://api.example.com/v1/chat/completions',
          headers: { 'content-type': 'application/json', authorization: 'Bearer secret-key' },
          body: { model: 'curl-model', messages: [{ role: 'user', content: 'placeholder' }] },
          auth: 'bearer'
        })
      }))
    } as never;
    const h = new CharacterMapTaskHandler(
      fixture.dataSource,
      auditMock as never,
      new MockCharacterMapModelProvider(),
      undefined,
      connectionService
    );

    const result = await h.handle({
      ...ctx,
      authorId: fixture.authorId,
      workId: fixture.workId,
      model: 'curl-model',
      inputSummary: curlSummary
    });

    expect(result.relations_created).toBe(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const init = fetcher.mock.calls[0]![1] as { headers: Record<string, string>; body: string };
    expect(init.headers['authorization']).toBe('Bearer secret-key');
    expect(JSON.parse(init.body).model).toBe('curl-model');
    vi.unstubAllGlobals();
  });

  it('P3b：cURL 模板结构非法时 fail-open 回落既有 Provider（不抛错）', async () => {
    await quickChar('甲');
    await quickChar('乙');
    const model = new MockCharacterMapModelProvider({ output: { relations: [] } });
    const spy = vi.spyOn(model, 'generateCharacterMap');
    const connectionService = {
      getConnectionTemplate: vi.fn(async () => ({
        id: 'conn-1',
        template: JSON.stringify({ type: 'curl_openai_chat', method: 'GET', url: '', body: {} })
      }))
    } as never;
    const h = new CharacterMapTaskHandler(
      fixture.dataSource,
      auditMock as never,
      model,
      undefined,
      connectionService
    );
    const result = await h.handle({
      ...ctx,
      authorId: fixture.authorId,
      workId: fixture.workId,
      inputSummary: curlSummary
    });
    expect(result.relations_considered).toBe(0);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  // 批次 5 T5.1：角色清单超过单次提示词上限（60）时标记 input_truncated
  it('角色清单超过单次上限：input_truncated=true，未超限为 false', async () => {
    const repo = fixture.dataSource.getRepository(CharacterEntity);
    const chars = Array.from({ length: 61 }, (_, index) => {
      const name = `角色${index}`;
      return repo.create({
        id: require('node:crypto').randomUUID(),
        work_id: fixture.workId,
        name, name_key: name.toLowerCase(),
        identity: null, age: 20, gender: '男',
        personality: '', experience: '', country_region: null, faith: null,
        faction: null, race: null, occupation: null, age_band: 'young',
        attributes: [], avatar_asset_id: null,
        status: 'active', merged_into_id: null,
        archived_at: null, archived_by: null,
        origin: 'manual', version: 1
      });
    });
    await repo.save(chars);

    const h = makeHandler(new MockCharacterMapModelProvider());
    const result = await h.handle({ ...ctx, authorId: fixture.authorId, workId: fixture.workId });
    expect(result.input_truncated).toBe(true);
    expect(result.type_fallbacks).toBeUndefined();

    const detail = auditMock.record.mock.calls[0]![4] as Record<string, unknown>;
    expect(detail.input_truncated).toBe(true);
  });
});
