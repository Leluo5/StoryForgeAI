import { describe, expect, it, vi } from 'vitest';
import type { SelectionCharacterEntry, SelectionKnowledgeEntry } from '@storyforge/contracts';
import type { EditorCommandContext, EditorCommandHost } from '../types';
import { createEntityCommands, characterCandidateLabel, orderedCharacters } from './entity';

const character = (name: string, identity: string | null): SelectionCharacterEntry => ({
  id: crypto.randomUUID(),
  name,
  identity,
  aliases: [],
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
      character_ids: characters.map((entry) => entry.id),
      knowledge_entry_ids: entries.map((entry) => entry.id),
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
