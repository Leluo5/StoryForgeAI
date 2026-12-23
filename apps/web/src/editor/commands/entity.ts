import type {
  CommandAvailability,
  CommandId,
  EditorCommand,
  EditorCommandContext,
  EntitySearchModel,
  EntitySearchOption,
  EntitySelectionPayload,
  MenuItemModel
} from '../types';
import type { SelectionCharacterEntry } from '@storyforge/contracts';
import { isRecommendedCommand } from '../selection/recommendations';

// ───────────────────────────── 实体联动命令（W22 P1） ─────────────────────────────
// 真源：选区菜单强化设计-P1P2 §三 + 产品口径 1/3。
// 边界：
// - 只在语义/实体命中时插入（isRecommendedCommand），未命中整组不渲染；
// - 打开角色卡在右栏就地展开，不跳抽屉再搜索；
// - 同名角色（或同名设定）以「名字 · 身份」子菜单列出，供「不是这个角色」纠正；
// - 加入生成复用 M-Ed-2 的注入包/上下文（host.addKnowledgeToGeneration），不新建通道；
// - D-2=C「搜索优先」：全量索引 > 5 条时子菜单首项插入「搜索角色…」，进入后本地过滤
//   名字 / 别名 / 身份；≤5 条时保持改造前的子菜单口径（逐字节不变）。

/** 全量角色索引超过该条数才出现搜索项（≤5 条时全部落在推荐里，不需要搜索） */
export const CHARACTER_SEARCH_MIN_TOTAL = 5;

/** 搜索项 id（子菜单首项，只负责展开本地过滤面板，不执行父命令） */
export const CHARACTER_SEARCH_ITEM_ID = 'character.search' as CommandId;


/** 命中角色的展示文案：有身份时「名字 · 身份」（设计 §3.1） */
export function characterCandidateLabel(entry: { name: string; identity: string | null }): string {
  return entry.identity ? `${entry.name} · ${entry.identity}` : entry.name;
}

/** 按推荐顺序取出命中的角色（最多 5 个，同名可切换） */
export function orderedCharacters(ctx: EditorCommandContext) {
  const ids = ctx.recommendation?.character_ids ?? [];
  const all = ctx.selectionEntities?.characters ?? [];
  return ids
    .map((id) => all.find((entry) => entry.id === id))
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
}

/** 按推荐顺序取出命中的知识/设定条目（最多 5 个） */
export function orderedKnowledge(ctx: EditorCommandContext) {
  const ids = ctx.recommendation?.knowledge_entry_ids ?? [];
  const all = ctx.selectionEntities?.knowledge ?? [];
  return ids
    .map((id) => all.find((entry) => entry.id === id))
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
}

/** 推荐 + 宿主接线都存在才渲染（能力缺失不渲染，C7） */
function entityAvailability(
  ctx: EditorCommandContext,
  id: CommandId,
  connected: boolean
): CommandAvailability {
  if (!isRecommendedCommand(ctx, id)) return { available: false, hidden: true };
  if (!connected) return { available: false, hidden: true };
  return { available: true };
}

function characterPayload(ctx: EditorCommandContext, selectedId?: string): EntitySelectionPayload {
  const list = orderedCharacters(ctx);
  const id = selectedId ?? list[0]?.id ?? '';
  return { id, candidates: list.map((entry) => ({ id: entry.id, label: characterCandidateLabel(entry) })) };
}

function knowledgePayload(ctx: EditorCommandContext, selectedId?: string): EntitySelectionPayload {
  const list = orderedKnowledge(ctx);
  const id = selectedId ?? list[0]?.id ?? '';
  return {
    id,
    candidates: list.map((entry) => ({ id: entry.id, label: `${entry.title} · ${entry.entry_type === 'setting' ? '设定集' : entry.entry_type}` }))
  };
}

/** 同名候选子菜单：≥2 个候选时列出「名字 · 身份」，选中即打开对应角色 */
function characterChildItems(ctx: EditorCommandContext): readonly MenuItemModel[] {
  const list = orderedCharacters(ctx);
  const items: MenuItemModel[] = list.length < 2
    ? []
    : list.map((entry) => ({
        id: `character.card:${entry.id}` as CommandId,
        label: characterCandidateLabel(entry),
        available: true,
        hidden: false,
        entityId: entry.id,
        parentId: 'character.card'
      }));
  // 搜索优先（D-2=C）：全量索引 > 5 条时首项插入；≤5 条时原样返回（保持改造前行为）
  const search = characterSearchItem(ctx);
  return search ? [search, ...items] : items;
}

/** 全量角色 → 本地搜索候选（过滤文本：名字 / 别名 / 身份） */
export function characterSearchOptions(
  characters: readonly SelectionCharacterEntry[]
): EntitySearchOption[] {
  return characters.map((entry) => ({
    id: entry.id,
    label: characterCandidateLabel(entry),
    keywords: [entry.name, ...entry.aliases, ...(entry.identity ? [entry.identity] : [])]
  }));
}

/** 「搜索角色…」子项：全量索引 ≤5 条时返回 undefined（不出现搜索项） */
export function characterSearchItem(ctx: EditorCommandContext): MenuItemModel | undefined {
  const characters = ctx.selectionEntities?.characters ?? [];
  if (characters.length <= CHARACTER_SEARCH_MIN_TOTAL) return undefined;
  const search: EntitySearchModel = {
    label: '搜索角色',
    emptyLabel: '未找到匹配角色（可试名字、别名或身份）',
    parentId: 'character.card',
    options: characterSearchOptions(characters)
  };
  return {
    id: CHARACTER_SEARCH_ITEM_ID,
    label: '搜索角色…',
    available: true,
    hidden: false,
    search
  };
}

function knowledgeChildItems(ctx: EditorCommandContext): readonly MenuItemModel[] {
  const list = orderedKnowledge(ctx);
  if (list.length < 2) return [];
  return list.map((entry) => ({
    id: `knowledge.lookup:${entry.id}` as CommandId,
    label: entry.title,
    available: true,
    hidden: false,
    entityId: entry.id,
    parentId: 'knowledge.lookup'
  }));
}

/** 创建实体联动命令（知识与角色组，W22） */
export function createEntityCommands(): EditorCommand[] {
  return [
    {
      id: 'character.card',
      label: '打开角色卡',
      group: 'knowledge',
      cost: 'short',
      recommended: true,
      when: (ctx) => entityAvailability(ctx, 'character.card', Boolean(ctx.host?.openCharacterCard)),
      labelFor: (ctx) => {
        const first = orderedCharacters(ctx)[0];
        return first ? `打开角色卡：${characterCandidateLabel(first)}` : '打开角色卡';
      },
      childItems: characterChildItems,
      run: (ctx) => {
        if (!ctx.host?.openCharacterCard) return true;
        const payload = characterPayload(ctx, ctx.entityId);
        if (!payload.id) return true;
        ctx.host.openCharacterCard(payload);
        return true;
      }
    },
    {
      id: 'character.relations',
      label: '查关系',
      group: 'knowledge',
      cost: 'short',
      recommended: true,
      when: (ctx) => entityAvailability(ctx, 'character.relations', Boolean(ctx.host?.openCharacterRelations)),
      labelFor: (ctx) => {
        const first = orderedCharacters(ctx)[0];
        return first ? `查关系：${characterCandidateLabel(first)}` : '查关系';
      },
      run: (ctx) => {
        if (!ctx.host?.openCharacterRelations) return true;
        const payload = characterPayload(ctx);
        if (!payload.id) return true;
        ctx.host.openCharacterRelations(payload);
        return true;
      }
    },
    {
      id: 'knowledge.lookup',
      label: '查看设定',
      group: 'knowledge',
      cost: 'short',
      recommended: true,
      when: (ctx) => entityAvailability(ctx, 'knowledge.lookup', Boolean(ctx.host?.openKnowledgeEntry)),
      labelFor: (ctx) => {
        const first = orderedKnowledge(ctx)[0];
        return first ? `查看设定：${first.title}` : '查看设定';
      },
      childItems: knowledgeChildItems,
      run: (ctx) => {
        if (!ctx.host?.openKnowledgeEntry) return true;
        const payload = knowledgePayload(ctx, ctx.entityId);
        if (!payload.id) return true;
        ctx.host.openKnowledgeEntry(payload);
        return true;
      }
    },
    {
      id: 'knowledge.inject',
      label: '加入本轮生成',
      group: 'knowledge',
      cost: 'short',
      recommended: true,
      when: (ctx) => entityAvailability(ctx, 'knowledge.inject', Boolean(ctx.host?.addKnowledgeToGeneration)),
      labelFor: (ctx) => {
        const first = orderedKnowledge(ctx)[0];
        return first ? `加入本轮生成：${first.title}` : '加入本轮生成';
      },
      run: (ctx) => {
        if (!ctx.host?.addKnowledgeToGeneration) return true;
        const payload = knowledgePayload(ctx);
        if (!payload.id) return true;
        ctx.host.addKnowledgeToGeneration(payload);
        return true;
      }
    }
  ];
}

/** 默认命令实例（注册表组装用） */
export const entityCommands: readonly EditorCommand[] = createEntityCommands();
