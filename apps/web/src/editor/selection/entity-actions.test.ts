import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCommandRegistry } from '../commands/registry';
import { buildCommandTree } from '../commands/tree';
import type { EditorCommandContext, EntityMatch, SelectionMetadata } from '../types';
import { createEntityCommands, entityLabel, topEntity } from './entity-actions';
import { EntityIndexStore, buildEntityIndex, matchEntities, readEntityCorrections } from './entity-index';
import { buildSelectionMetadata } from './selection-metadata';

// ───────────── M3c-14 T03/T04：实体动作接线、同名纠正与右栏角色卡（SEL-05/06/07） ─────────────

function selection(overrides: Partial<SelectionMetadata> = {}): SelectionMetadata {
  return { kind: 'character-name', confidence: 0.95, entities: [], recommendations: [], ...overrides };
}

function entity(overrides: Partial<EntityMatch> = {}): EntityMatch {
  return { id: 'char-1', kind: 'character', name: '沈砚', subtitle: '军师', confidence: 0.95, matchedBy: 'exact', ...overrides };
}

function ctx(overrides: Partial<EditorCommandContext> = {}): EditorCommandContext {
  return {
    snapshot: { from: 5, to: 7, text: '沈砚', baseVersion: 1 },
    readonly: false,
    saveState: 'saved',
    aiTaskRunning: false,
    capabilities: { knowledge: true, recommend: true, roleMarks: true, aiMenu: true },
    params: {},
    ...overrides,
  };
}

function host(overrides: Record<string, unknown> = {}): NonNullable<EditorCommandContext['host']> {
  return {
    view: { state: {}, dispatch: vi.fn() } as never,
    workId: 'work-1',
    chapterId: 'chapter-1',
    openCommentComposer: vi.fn(),
    showToast: vi.fn(),
    clipboard: { writeText: vi.fn(async () => undefined), readText: vi.fn(async () => '') },
    ...overrides,
  } as NonNullable<EditorCommandContext['host']>;
}

const registry = createCommandRegistry(createEntityCommands());

function run(id: string, context: EditorCommandContext): void {
  const command = registry.get(id as Parameters<typeof registry.get>[0]);
  expect(command).toBeDefined();
  void command?.run(context);
}

describe('实体动作命令', () => {
  it('打开角色卡 → 右栏就地展开（dossier）', () => {
    const openCharacterCard = vi.fn();
    const showToast = vi.fn();
    run('character.openCard', ctx({
      selection: selection({ entities: [entity()], recommendations: ['character.openCard'] }),
      host: host({ openCharacterCard, showToast }),
    }));
    expect(openCharacterCard).toHaveBeenCalledWith('char-1', 'dossier');
    expect(showToast).toHaveBeenCalled();
  });

  it('查关系 → 右栏角色面板关系页（relations）', () => {
    const openCharacterCard = vi.fn();
    run('character.relations', ctx({
      selection: selection({ entities: [entity()], recommendations: ['character.relations'] }),
      host: host({ openCharacterCard }),
    }));
    expect(openCharacterCard).toHaveBeenCalledWith('char-1', 'relations');
  });

  it('宿主未接线时提示未就绪，不静默降级', () => {
    const showToast = vi.fn();
    run('character.openCard', ctx({
      selection: selection({ entities: [entity()], recommendations: ['character.openCard'] }),
      host: host({ showToast }),
    }));
    expect(showToast).toHaveBeenCalledWith('角色卡暂未就绪', { durationMs: 0 });
  });

  it('查设定 → 打开知识条目', () => {
    const openKnowledgeEntry = vi.fn();
    run('knowledge.lookup', ctx({
      selection: selection({
        kind: 'setting-term',
        entities: [entity({ id: 'entry-1', kind: 'setting', name: '玄天剑宗', subtitle: '宗门' })],
        recommendations: ['knowledge.lookup'],
      }),
      host: host({ openKnowledgeEntry }),
    }));
    expect(openKnowledgeEntry).toHaveBeenCalledWith('entry-1');
  });

  it('加入本轮生成 → 复用 GenerationExtras 通道（只传 id/kind/名字）', () => {
    const addEntityToGeneration = vi.fn();
    run('knowledge.useInGeneration', ctx({
      selection: selection({
        kind: 'setting-term',
        entities: [entity({ id: 'entry-1', kind: 'setting', name: '玄天剑宗' })],
        recommendations: ['knowledge.useInGeneration'],
      }),
      host: host({ addEntityToGeneration }),
    }));
    expect(addEntityToGeneration).toHaveBeenCalledWith({ id: 'entry-1', kind: 'setting', name: '玄天剑宗' });
  });
});

afterEach(() => {
  localStorage.clear();
});

describe('同名纠正（SEL-06）', () => {
  it('同名多候选时推荐「打开角色卡 + 不是这个角色」，纠正后下次不再推荐该角色', () => {
    const entries = buildEntityIndex({
      characters: [
        { id: 'char-1', name: '沈砚', aliases: [], identity: '军师' } as never,
        { id: 'char-2', name: '沈砚', aliases: [], identity: '剑客' } as never,
      ],
    });
    const matches = matchEntities('沈砚', entries);
    // 同名候选按身份排序（剑客 < 军师），展示「名字 · 身份」
    expect(matches.map((match) => match.id).sort()).toEqual(['char-1', 'char-2']);
    expect(new Set(matches.map(entityLabel))).toEqual(new Set(['沈砚 · 军师', '沈砚 · 剑客']));

    const metadata = buildSelectionMetadata({ text: '沈砚', flags: { semantic: true, entities: true }, entityMatches: matches });
    expect(metadata?.recommendations).toEqual(['character.openCard', 'character.notThis']);

    // 执行纠正：写入本机纠正表（按作品）
    const showToast = vi.fn();
    run('character.notThis', ctx({
      selection: selection({ entities: matches, recommendations: ['character.openCard', 'character.notThis'] }),
      host: host({ workId: 'work-1', showToast }),
      // 模拟命令内 localStorage：命令层直接调用 addEntityCorrection（默认 localStorage）
    }));
    expect(showToast).toHaveBeenCalledWith('已记为不是「沈砚」，下次不再推荐该角色', { durationMs: 3000 });

    // 纠正已写入本机纠正表（按作品），下一次匹配排除被纠正的角色（保留另一同名候选）
    const corrections = readEntityCorrections('work-1');
    expect(Object.keys(corrections)).toEqual(['沈砚']);
    expect(corrections['沈砚']).toHaveLength(1);
    const correctedId = corrections['沈砚']?.[0];
    const next = matchEntities('沈砚', entries, { corrections });
    expect(next).toHaveLength(1);
    expect(next[0]?.id).not.toBe(correctedId);
  });

  it('单候选时第二条是「查关系」，不是纠正', () => {
    const metadata = buildSelectionMetadata({
      text: '沈砚',
      flags: { semantic: true, entities: true },
      entityMatches: [entity()],
    });
    expect(metadata?.recommendations).toEqual(['character.openCard', 'character.relations']);
  });
});

describe('实体动作在菜单中的位置与开关', () => {
  it('实体动作追加在知识与角色组末尾，标「推荐」并带「名字 · 身份」副标题', () => {
    const groups = buildCommandTree(
      ctx({
        selection: selection({
          entities: [entity()],
          recommendations: ['character.openCard', 'character.relations'],
        }),
      }),
      registry
    );
    const knowledge = groups.find((group) => group.id === 'knowledge')?.items ?? [];
    expect(knowledge.map((item) => item.id)).toEqual(['character.openCard', 'character.relations']);
    expect(knowledge[0]?.recommended).toBe(true);
    expect(knowledge[0]?.subtitle).toBe('沈砚 · 军师');
  });

  it('实体开关关闭（无 selection 元数据）时不出现任何实体动作（SEL-05）', () => {
    const groups = buildCommandTree(ctx(), registry);
    const ids = groups.flatMap((group) => group.items.map((item) => item.id));
    expect(ids).not.toContain('character.openCard');
    expect(ids).not.toContain('knowledge.lookup');
  });

  it('topEntity 按类型取第一个命中', () => {
    expect(topEntity(ctx({ selection: selection({ entities: [entity()] }) }), 'character')?.id).toBe('char-1');
    expect(topEntity(ctx({ selection: selection({ entities: [entity()] }) }), 'setting')).toBeUndefined();
    expect(topEntity(ctx(), 'character')).toBeUndefined();
  });

  it('索引缓存与作品绑定（切作品重建，SEL-07）', async () => {
    const store = new EntityIndexStore();
    let calls = 0;
    const loader = async (): Promise<readonly never[]> => {
      calls += 1;
      return [];
    };
    await store.get('work-1', loader);
    await store.get('work-2', loader);
    expect(calls).toBe(2);
  });
});
