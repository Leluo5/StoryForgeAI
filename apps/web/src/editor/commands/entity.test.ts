import { describe, expect, it, vi } from 'vitest';
import type { SelectionCharacterEntry, SelectionKnowledgeEntry } from '@storyforge/contracts';
import type { EditorCommandContext, EditorCommandHost } from '../types';
import { filterEntitySearchOptions } from '../context-menu/entity-search';
import {
  CHARACTER_SEARCH_ITEM_ID,
  characterCandidateLabel,
  characterSearchOptions,
  createEntityCommands,
  orderedCharacters
} from './entity';

const character = (name: string, identity: string | null, aliases: string[] = []): SelectionCharacterEntry => ({
  id: crypto.randomUUID(),
  name,
  identity,
  aliases,
  last_appearance: null
});

const knowledge = (title: string, entryType = 'setting'): SelectionKnowledgeEntry => ({
  id: crypto.randomUUID(),
  title,
  entry_type: entryType,
  tags: [],
  library_scope: 'work'
});

function makeContext(options: {
  characters?: SelectionCharacterEntry[];
  knowledge?: SelectionKnowledgeEntry[];
  passed?: boolean;
  host?: Partial<EditorCommandHost>;
  entityId?: string;
}): EditorCommandContext {
  const characters = options.characters ?? [];
  const entries = options.knowledge ?? [];
  return {
    snapshot: { from: 1, to: 5, text: '林晚', baseVersion: 1 },
    readonly: false,
    saveState: 'saved',
    aiTaskRunning: false,
    capabilities: { knowledge: false, recommend: false, roleMarks: false, aiMenu: true },
    params: {},
    recommendation: {
      type: characters.length > 0 ? 'name' : entries.length > 0 ? 'setting' : 'description',
      confidence: 1,
      // 与 semantic.ts 口径一致：推荐 id 最多 5 个（全量索引仍全量下发）
      character_ids: characters.slice(0, 5).map((entry) => entry.id),
      knowledge_entry_ids: entries.slice(0, 5).map((entry) => entry.id),
      passed_threshold: options.passed ?? true,
      skipped: false
    },
    selectionEntities: { characters, knowledge: entries },
    ...(options.entityId ? { entityId: options.entityId } : {}),
    host: {
      view: {} as EditorCommandHost['view'],
      workId: 'work-1',
      chapterId: 'chapter-1',
      openCommentComposer: vi.fn(),
      showToast: vi.fn(),
      clipboard: { writeText: async () => undefined, readText: async () => '' },
      ...options.host
    } as EditorCommandHost
  };
}

const commands = createEntityCommands();
const byId = (id: string) => commands.find((command) => command.id === id)!;

describe('W22 实体联动命令', () => {
  it('未命中 / 未过阈值 / 宿主未接线时整项隐藏', () => {
    const empty = makeContext({});
    expect(byId('character.card').when!(empty)).toMatchObject({ available: false, hidden: true });

    const below = makeContext({ characters: [character('林晚', '主角')], passed: false });
    expect(byId('character.card').when!(below)).toMatchObject({ hidden: true });

    const noHost = makeContext({ characters: [character('林晚', '主角')] });
    expect(byId('character.card').when!(noHost)).toMatchObject({ hidden: true });
  });

  it('人名命中：标签带「名字 · 身份」，打开角色卡 / 查关系各走宿主', () => {
    const hero = character('林晚', '主角');
    const openCharacterCard = vi.fn();
    const openCharacterRelations = vi.fn();
    const ctx = makeContext({
      characters: [hero],
      host: { openCharacterCard, openCharacterRelations }
    });

    expect(byId('character.card').when!(ctx)).toMatchObject({ available: true });
    expect(byId('character.card').labelFor!(ctx)).toBe('打开角色卡：林晚 · 主角');
    expect(byId('character.relations').labelFor!(ctx)).toBe('查关系：林晚 · 主角');

    void byId('character.card').run(ctx);
    expect(openCharacterCard).toHaveBeenCalledWith({ id: hero.id, candidates: [{ id: hero.id, label: '林晚 · 主角' }] });
    void byId('character.relations').run(ctx);
    expect(openCharacterRelations).toHaveBeenCalledWith({ id: hero.id, candidates: [{ id: hero.id, label: '林晚 · 主角' }] });
  });

  it('同名角色：候选按「名字 · 身份」列出，选子项以 entityId 纠正', () => {
    const first = character('林晚', '主角');
    const second = character('林晚', '反派');
    const openCharacterCard = vi.fn();
    const ctx = makeContext({ characters: [first, second], host: { openCharacterCard } });

    expect(orderedCharacters(ctx).map((entry) => entry.name)).toEqual(['林晚', '林晚']);
    const children = byId('character.card').childItems!(ctx);
    expect(children.map((child) => child.label)).toEqual(['林晚 · 主角', '林晚 · 反派']);

    const corrected = makeContext({
      characters: [first, second],
      host: { openCharacterCard },
      entityId: second.id
    });
    void byId('character.card').run(corrected);
    expect(openCharacterCard).toHaveBeenCalledWith({
      id: second.id,
      candidates: [
        { id: first.id, label: '林晚 · 主角' },
        { id: second.id, label: '林晚 · 反派' }
      ]
    });
  });

  it('设定词命中：查看设定 / 加入本轮生成；多候选给子菜单', () => {
    const setting = knowledge('灵力体系');
    const other = knowledge('宗门志', 'article');
    const openKnowledgeEntry = vi.fn();
    const addKnowledgeToGeneration = vi.fn();
    const ctx = makeContext({
      knowledge: [setting, other],
      host: { openKnowledgeEntry, addKnowledgeToGeneration }
    });

    expect(byId('knowledge.lookup').labelFor!(ctx)).toBe('查看设定：灵力体系');
    expect(byId('knowledge.lookup').childItems!(ctx).map((child) => child.label)).toEqual(['灵力体系', '宗门志']);
    void byId('knowledge.inject').run(ctx);
    expect(addKnowledgeToGeneration).toHaveBeenCalledWith({
      id: setting.id,
      candidates: [
        { id: setting.id, label: '灵力体系 · 设定集' },
        { id: other.id, label: '宗门志 · article' }
      ]
    });
  });

  it('候选标签：无身份时只显示名字', () => {
    expect(characterCandidateLabel({ name: '无名', identity: null })).toBe('无名');
    expect(characterCandidateLabel({ name: '贺兰策', identity: '长老' })).toBe('贺兰策 · 长老');
  });

  it('命令成本均为短（只读/本地动作）', () => {
    for (const command of commands) expect(command.cost).toBe('short');
    for (const command of commands) expect(command.recommended).toBe(true);
  });
});

/** 全量角色索引夹具：第 57 名带别名、每 10 名带身份（用于 >50 的定位场景） */
function roster(count: number): SelectionCharacterEntry[] {
  return Array.from({ length: count }, (_, index) => {
    const entry = character(
      `角色${String(index + 1).padStart(2, '0')}`,
      index % 10 === 0 ? '掌门' : null,
      index === 56 ? ['策老'] : []
    );
    return entry;
  });
}

describe('D-2=C 角色子菜单「搜索优先」', () => {
  it('全量索引 >50：首项「搜索角色…」，推荐仍只保留 5 条', () => {
    const entries = roster(60);
    const ctx = makeContext({ characters: entries, host: { openCharacterCard: vi.fn() } });

    const children = byId('character.card').childItems!(ctx);
    expect(children[0]).toMatchObject({
      id: CHARACTER_SEARCH_ITEM_ID,
      label: '搜索角色…',
      available: true,
      hidden: false
    });
    // 全量索引进搜索面板（零请求），推荐候选仍是 5 条
    expect(children[0]!.search?.options).toHaveLength(60);
    expect(children[0]!.search?.parentId).toBe('character.card');
    expect(orderedCharacters(ctx)).toHaveLength(5);
    expect(children.slice(1)).toHaveLength(5);
    expect(children[1]!.label).toBe('角色01 · 掌门');
    // 第 6 名及以后只能通过搜索定位
    expect(children.slice(1).map((child) => child.entityId)).not.toContain(entries[56]!.id);
  });

  it('全量索引 >50：搜索可按名字 / 别名 / 身份命中', () => {
    const entries = roster(60);
    const options = characterSearchOptions(entries);

    expect(filterEntitySearchOptions(options, '角色57')).toEqual([
      { id: entries[56]!.id, label: '角色57', keywords: ['角色57', '策老'] }
    ]);
    expect(filterEntitySearchOptions(options, '策老').map((option) => option.id)).toEqual([entries[56]!.id]);
    expect(filterEntitySearchOptions(options, '掌门')).toHaveLength(6);
    expect(filterEntitySearchOptions(options, '掌门')[0]!.label).toBe('角色01 · 掌门');
    expect(filterEntitySearchOptions(options, '查无此人')).toEqual([]);
  });

  it('全量索引 ≤5：不出现搜索项，候选与改造前逐字节一致', () => {
    const five = roster(5);
    const fiveCtx = makeContext({ characters: five, host: { openCharacterCard: vi.fn() } });
    const fiveChildren = byId('character.card').childItems!(fiveCtx);
    expect(fiveChildren.map((child) => child.id)).toEqual(
      five.map((entry) => `character.card:${entry.id}`)
    );
    expect(fiveChildren.some((child) => child.search)).toBe(false);

    const twoCtx = makeContext({ characters: five.slice(0, 2), host: { openCharacterCard: vi.fn() } });
    expect(byId('character.card').childItems!(twoCtx)).toHaveLength(2);

    // 单候选：改造前不出子菜单，改造后同样不出
    const oneCtx = makeContext({ characters: five.slice(0, 1), host: { openCharacterCard: vi.fn() } });
    expect(byId('character.card').childItems!(oneCtx)).toEqual([]);
  });

  it('零候选 / 索引缺失：不出现搜索项也不出子菜单', () => {
    const empty = makeContext({});
    expect(byId('character.card').childItems!(empty)).toEqual([]);
    const noIndex: EditorCommandContext = { ...makeContext({}), selectionEntities: undefined };
    expect(byId('character.card').childItems!(noIndex)).toEqual([]);
  });

  it('5 条推荐行为不回归：标签、payload 与子项顺序保持原样', () => {
    const entries = roster(5);
    const openCharacterCard = vi.fn();
    const ctx = makeContext({ characters: entries, host: { openCharacterCard } });

    expect(byId('character.card').labelFor!(ctx)).toBe('打开角色卡：角色01 · 掌门');
    void byId('character.card').run(ctx);
    expect(openCharacterCard).toHaveBeenCalledWith({
      id: entries[0]!.id,
      candidates: entries.map((entry) => ({ id: entry.id, label: characterCandidateLabel(entry) }))
    });
  });
});

/** T1.5 大索引夹具：120 个角色，前 30 名共用「云隐」前缀（前缀命中 30），其余为独立名字 */
function largeRoster(): SelectionCharacterEntry[] {
  const clan = Array.from({ length: 30 }, (_, index) =>
    character(`云隐${String(index + 1).padStart(2, '0')}`, index % 3 === 0 ? '云隐弟子' : null)
  );
  const rest = Array.from({ length: 90 }, (_, index) =>
    character(`散修${String(index + 1).padStart(2, '0')}`, null)
  );
  return [...clan, ...rest];
}

describe('T1.5 120 角色场景（D-2=C 搜索优先）', () => {
  it('搜索项覆盖全量 120 条，推荐仍只保留 5 条，第 6 名及以后只能靠搜索定位', () => {
    const entries = largeRoster();
    expect(entries).toHaveLength(120);
    const openCharacterCard = vi.fn();
    const ctx = makeContext({ characters: entries, host: { openCharacterCard } });

    const children = byId('character.card').childItems!(ctx);
    // 首项搜索项 + 5 条推荐候选
    expect(children).toHaveLength(6);
    expect(children[0]).toMatchObject({ id: CHARACTER_SEARCH_ITEM_ID, label: '搜索角色…' });
    expect(children[0]!.search?.options).toHaveLength(120);
    expect(children.slice(1).map((child) => child.entityId)).toEqual(entries.slice(0, 5).map((entry) => entry.id));
    // 第 6 名（下标 5）及之后不在推荐子菜单内
    expect(children.slice(1).map((child) => child.entityId)).not.toContain(entries[5]!.id);

    // payload 语义不变：id 取推荐首位，candidates 仍是 ≤5 的推荐候选
    void byId('character.card').run(ctx);
    expect(openCharacterCard).toHaveBeenCalledWith({
      id: entries[0]!.id,
      candidates: entries.slice(0, 5).map((entry) => ({ id: entry.id, label: characterCandidateLabel(entry) }))
    });
  });

  it('前缀命中 30 个：第 6 名及以后（含第 30 名）可按名字精确定位', () => {
    const entries = largeRoster();
    const options = characterSearchOptions(entries);

    const prefixHits = filterEntitySearchOptions(options, '云隐');
    expect(prefixHits).toHaveLength(30);
    expect(prefixHits.map((option) => option.id)).toEqual(entries.slice(0, 30).map((entry) => entry.id));

    // 第 6 名与第 30 名（推荐子菜单都不可见）都能按名字唯一命中
    expect(filterEntitySearchOptions(options, '云隐06').map((option) => option.id)).toEqual([entries[5]!.id]);
    expect(filterEntitySearchOptions(options, '云隐30').map((option) => option.id)).toEqual([entries[29]!.id]);
    // 身份同样参与过滤：只有每 3 名带「云隐弟子」
    expect(filterEntitySearchOptions(options, '云隐弟子')).toHaveLength(10);
  });

  it('前缀命中 30 个：别名与身份仍可命中原角色（120 条索引不退化）', () => {
    const entries = largeRoster();
    entries[79] = { ...entries[79]!, aliases: ['策老'] };
    const options = characterSearchOptions(entries);

    expect(filterEntitySearchOptions(options, '策老').map((option) => option.id)).toEqual([entries[79]!.id]);
    expect(filterEntitySearchOptions(options, '查无此人')).toEqual([]);
  });
});
