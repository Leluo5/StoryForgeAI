import type { CommandId, EditorCommand, EditorCommandContext, EntityMatch } from '../types';
import { addEntityCorrection } from './entity-index';
import { recommendedWhen } from './recommendations';

// ───────────────────────────── 实体联动动作（M3c-14 T03/T04） ─────────────────────────────
// 真源：M3c-14 02-技术方案 §五.3（三个动作）+ 设计 §三。
// 口径：
// - 只在实体命中（`selection.entities` 非空、置信度 ≥0.7）时进入推荐集合；
// - 打开角色卡走右栏就地展开（M3c-13 深链），不跳抽屉、不新建路由；
// - 加入本轮生成复用 M-Ed-2 注入包通道（host.addEntityToGeneration），不新建通道；
// - 所有动作都不改变选区，执行后由菜单统一归还焦点；
// - 「不是这个角色」写本机纠正表（按作品），下次同名不再推荐该角色（SEL-06）。

/** 取当前选区命中的第一个指定类型实体（已按置信度降序） */
export function topEntity(ctx: EditorCommandContext, kind: EntityMatch['kind']): EntityMatch | undefined {
  return ctx.selection?.entities.find((entity) => entity.kind === kind);
}

/** 「名字 · 身份」副标题（无身份时只显示名字） */
export function entityLabel(entity: EntityMatch): string {
  return entity.subtitle ? `${entity.name} · ${entity.subtitle}` : entity.name;
}

/** 副标题回调工厂：实体动作菜单项统一展示命中实体 */
function subtitleFor(kind: EntityMatch['kind']) {
  return (ctx: EditorCommandContext): string | undefined => {
    const entity = topEntity(ctx, kind);
    return entity ? entityLabel(entity) : undefined;
  };
}

/** 缺少宿主回调时提示未就绪（不静默降级） */
function notifyNotReady(ctx: EditorCommandContext, message: string): boolean {
  ctx.host?.showToast(message, { durationMs: 0 });
  return true;
}

/**
 * 实体联动命令（T03/T04）：打开角色卡 / 查关系 / 不是这个角色 / 查设定 / 加入本轮生成。
 * 五个动作都注册在「知识与角色」组（D01），与既有 knowledge.* 命令同组。
 */
export function createEntityCommands(): EditorCommand[] {
  return [
    {
      id: 'character.openCard',
      label: '打开角色卡',
      group: 'knowledge',
      recommended: true,
      when: recommendedWhen('character.openCard'),
      subtitleFor: subtitleFor('character'),
      run: (ctx) => {
        const entity = topEntity(ctx, 'character');
        if (!entity) return true;
        if (!ctx.host?.openCharacterCard) return notifyNotReady(ctx, '角色卡暂未就绪');
        ctx.host.openCharacterCard(entity.id, 'dossier');
        ctx.host.showToast(`已打开角色卡：${entity.name}`, { durationMs: 3000 });
        return true;
      },
      aliases: ['角色', '角色卡', '人物'],
    },
    {
      id: 'character.relations',
      label: '查关系',
      group: 'knowledge',
      recommended: true,
      when: recommendedWhen('character.relations'),
      subtitleFor: subtitleFor('character'),
      run: (ctx) => {
        const entity = topEntity(ctx, 'character');
        if (!entity) return true;
        if (!ctx.host?.openCharacterCard) return notifyNotReady(ctx, '关系面板暂未就绪');
        // 右栏角色面板的「关系」页（M3c-2 关系面板入口）
        ctx.host.openCharacterCard(entity.id, 'relations');
        ctx.host.showToast(`已打开 ${entity.name} 的关系`, { durationMs: 3000 });
        return true;
      },
      aliases: ['关系', '人物关系'],
    },
    {
      id: 'character.notThis',
      label: '不是这个角色',
      group: 'knowledge',
      recommended: true,
      // 仅在同名多候选时进入推荐集合（其余情况由 selection-metadata 不列入）
      when: recommendedWhen('character.notThis'),
      subtitleFor: subtitleFor('character'),
      run: (ctx) => {
        const entity = topEntity(ctx, 'character');
        if (!entity) return true;
        if (!ctx.host) return notifyNotReady(ctx, '当前上下文不可用');
        addEntityCorrection(ctx.host.workId, entity.name, entity.id);
        ctx.host.showToast(`已记为不是「${entity.name}」，下次不再推荐该角色`, { durationMs: 3000 });
        return true;
      },
      aliases: ['不是', '纠正', '认错了'],
    },
    {
      id: 'knowledge.lookup',
      label: '查设定',
      group: 'knowledge',
      recommended: true,
      when: recommendedWhen('knowledge.lookup'),
      subtitleFor: subtitleFor('setting'),
      run: (ctx) => {
        const entity = topEntity(ctx, 'setting');
        if (!entity) return true;
        if (!ctx.host?.openKnowledgeEntry) return notifyNotReady(ctx, '知识条目暂未就绪');
        ctx.host.openKnowledgeEntry(entity.id);
        ctx.host.showToast(`已定位设定：${entity.name}`, { durationMs: 3000 });
        return true;
      },
      aliases: ['设定', '知识', '词条'],
    },
    {
      id: 'knowledge.useInGeneration',
      label: '加入本轮生成',
      group: 'knowledge',
      recommended: true,
      when: recommendedWhen('knowledge.useInGeneration'),
      subtitleFor: subtitleFor('setting'),
      run: (ctx) => {
        const entity = topEntity(ctx, 'setting');
        if (!entity) return true;
        if (!ctx.host?.addEntityToGeneration) return notifyNotReady(ctx, '生成上下文暂未就绪');
        ctx.host.addEntityToGeneration({ id: entity.id, kind: entity.kind, name: entity.name });
        ctx.host.showToast(`已加入本轮生成：${entity.name}`, { durationMs: 3000 });
        return true;
      },
      aliases: ['加入生成', '带入', '注入'],
    },
  ];
}

/** 实体动作 id（测试与埋点用） */
export const ENTITY_ACTION_COMMANDS: readonly CommandId[] = [
  'character.openCard',
  'character.relations',
  'character.notThis',
  'knowledge.lookup',
  'knowledge.useInGeneration',
];
