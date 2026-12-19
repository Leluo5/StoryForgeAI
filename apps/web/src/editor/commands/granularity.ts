import type { SelectionCost } from '@storyforge/contracts';

// W22 粒度扩展（P1）· 统一命令注册表（设计 §4）
// 真源：选区菜单强化设计-P1P2 §四。
// 口径：
//   - 段落 / 章节 / 剧情节点右键共用同一注册表，按粒度分组注册，不给每条命令加粒度判断；
//   - `when` 只声明粒度之外的可用条件（能力缺失/无选中）；
//   - 冲突时后注册覆盖前注册（与编辑器选择级注册表「保留首个」不同，这里按设计覆盖）；
//   - 不改变现有编辑器右键行为：选择级仍走 editor/commands/registry。

export type MenuGranularity = 'selection' | 'paragraph' | 'chapter' | 'plotNode';

export interface GranularityCommand {
  id: string;
  label: string;
  granularity: MenuGranularity;
  /** 预计耗时（短/中/长），与选择级命令同一口径 */
  cost: SelectionCost;
  /** 粒度之外的可用条件；缺省可用 */
  when?: (() => boolean) | undefined;
  run: () => void;
  aliases?: readonly string[];
}

export interface GranularityRegistry {
  get(id: string): GranularityCommand | undefined;
  byGranularity(granularity: MenuGranularity): readonly GranularityCommand[];
  all(): readonly GranularityCommand[];
}

/** 创建粒度注册表：同 id 后注册覆盖前注册（设计 §4.1） */
export function createGranularityRegistry(commands: readonly GranularityCommand[]): GranularityRegistry {
  const byId = new Map<string, GranularityCommand>();
  for (const command of commands) byId.set(command.id, command);
  return {
    get: (id) => byId.get(id),
    byGranularity: (granularity) => [...byId.values()].filter((command) => command.granularity === granularity),
    all: () => [...byId.values()]
  };
}

export interface GranularityMenuItem {
  id: string;
  label: string;
  cost: SelectionCost;
  disabled: boolean;
  run: () => void;
}

/** 按粒度生成菜单项（保持注册顺序；when=false 的项禁用而非隐藏，便于读屏知道能力存在） */
export function buildGranularityMenu(
  registry: GranularityRegistry,
  granularity: MenuGranularity
): GranularityMenuItem[] {
  return registry.byGranularity(granularity).map((command) => {
    const enabled = command.when ? command.when() : true;
    return {
      id: command.id,
      label: command.label,
      cost: command.cost,
      disabled: !enabled,
      run: command.run
    };
  });
}

/** 章节粒度宿主动作（由工作台注入；缺失的能力对应项禁用） */
export interface ChapterGranularityHandlers {
  /** 单章一致性检查：打开 W25a 现有入口并按章检查（口径 5） */
  checkConsistency?: ((chapterId: string) => void) | undefined;
  /** 章节元信息（标题/阶段/目标字数） */
  editMeta?: ((chapterId: string) => void) | undefined;
  /** 批量重命名（进入章节树批量条） */
  batchRename?: ((chapterId: string) => void) | undefined;
  /** 导出章节 Markdown（复用既有章节读取 + 前端序列化，不新增导出端点） */
  exportChapter?: ((chapterId: string) => void) | undefined;
  /** W3 6a：从上次位置继续（仅当有本机记录时注入） */
  resumeChapter?: ((chapterId: string) => void) | undefined;
}

/**
 * 章节粒度命令（设计 §4.1 章节组：一致性检查、导出、批量重命名）。
 * 单章一致性检查按口径 4 标「中」；导出/批量重命名为本地非 AI 动作标「短」。
 * 说明：章节命令与具体章节无关，`run` 由 `bindChapterGranularityMenu` 在右键时注入；
 * 本函数只负责分组、成本与可用性声明（直接执行是空操作）。
 */
export function createChapterGranularityCommands(
  handlers: ChapterGranularityHandlers
): GranularityCommand[] {
  return [
    {
      id: 'chapter.resume',
      label: '从上次位置继续',
      granularity: 'chapter',
      cost: 'short',
      when: () => Boolean(handlers.resumeChapter),
      run: () => undefined
    },
    {
      id: 'chapter.checkConsistency',
      label: '一致性检查（本章）',
      granularity: 'chapter',
      cost: 'medium',
      when: () => Boolean(handlers.checkConsistency),
      run: () => undefined
    },
    {
      id: 'chapter.export',
      label: '导出章节 Markdown',
      granularity: 'chapter',
      cost: 'short',
      when: () => Boolean(handlers.exportChapter),
      run: () => undefined
    },
    {
      id: 'chapter.batchRename',
      label: '批量重命名',
      granularity: 'chapter',
      cost: 'short',
      when: () => Boolean(handlers.batchRename),
      run: () => undefined
    }
  ];
}

/** 把章节粒度命令绑定到具体章节（右键时一次性构造，避免闭包捕获旧章节） */
export function bindChapterGranularityMenu(
  handlers: ChapterGranularityHandlers,
  chapterId: string
): GranularityMenuItem[] {
  const registry = createGranularityRegistry(createChapterGranularityCommands(handlers));
  return buildGranularityMenu(registry, 'chapter').map((item) => ({
    ...item,
    run: () => {
      switch (item.id) {
        case 'chapter.resume':
          handlers.resumeChapter?.(chapterId);
          break;
        case 'chapter.checkConsistency':
          handlers.checkConsistency?.(chapterId);
          break;
        case 'chapter.export':
          handlers.exportChapter?.(chapterId);
          break;
        case 'chapter.batchRename':
          handlers.batchRename?.(chapterId);
          break;
        default:
          break;
      }
    }
  }));
}

/** 段落粒度命令（设计 §4.1 段落组：润色、扩写、改写、加待办）——选择级菜单与段落把手共用 */
export interface ParagraphGranularityHandlers {
  polish?: (() => void) | undefined;
  expand?: (() => void) | undefined;
  rewrite?: (() => void) | undefined;
  addTodo?: (() => void) | undefined;
}

export function createParagraphGranularityCommands(
  handlers: ParagraphGranularityHandlers
): GranularityCommand[] {
  return [
    { id: 'edit.polish', label: '润色', granularity: 'paragraph', cost: 'medium', when: () => Boolean(handlers.polish), run: () => handlers.polish?.() },
    { id: 'edit.expand', label: '扩写', granularity: 'paragraph', cost: 'medium', when: () => Boolean(handlers.expand), run: () => handlers.expand?.() },
    { id: 'edit.rewrite', label: '改写', granularity: 'paragraph', cost: 'medium', when: () => Boolean(handlers.rewrite), run: () => handlers.rewrite?.() },
    { id: 'edit.addTodo', label: '加待办', granularity: 'paragraph', cost: 'short', when: () => Boolean(handlers.addTodo), run: () => handlers.addTodo?.() }
  ];
}

/** 剧情节点粒度宿主动作（设计 §4.1 节点组：作为推衍起点、起草本章、查看锚点） */
export interface PlotNodeGranularityHandlers {
  /** 作为推衍起点：选中节点，推衍面板以该节点发起 */
  startDerivation?: ((nodeId: string) => void) | undefined;
  /** 起草本章：按节点上下文创建章节起草任务（结果只进修订集，不直接写正文） */
  draftChapter?: ((nodeId: string) => void) | undefined;
  /** 查看锚点：选中节点，检查器展示关联段落 */
  viewAnchors?: ((nodeId: string) => void) | undefined;
}

/**
 * 剧情节点粒度命令（设计 §4.1）：由剧情画布右键菜单注入。
 * 「起草本章」走 AI 整章链路，按耗时口径标「长」；推衍起点/查看锚点为只读定位标「短」。
 */
export function createPlotNodeGranularityCommands(
  handlers: PlotNodeGranularityHandlers
): GranularityCommand[] {
  return [
    {
      id: 'plot.startDerivation',
      label: '作为推衍起点',
      granularity: 'plotNode',
      cost: 'short',
      when: () => Boolean(handlers.startDerivation),
      run: () => undefined
    },
    {
      id: 'plot.draftChapter',
      label: '起草本章',
      granularity: 'plotNode',
      cost: 'long',
      when: () => Boolean(handlers.draftChapter),
      run: () => undefined
    },
    {
      id: 'plot.viewAnchors',
      label: '查看锚点',
      granularity: 'plotNode',
      cost: 'short',
      when: () => Boolean(handlers.viewAnchors),
      run: () => undefined
    }
  ];
}

/** 把剧情节点粒度命令绑定到具体节点（右键时一次性构造，避免闭包捕获旧节点） */
export function bindPlotNodeGranularityMenu(
  handlers: PlotNodeGranularityHandlers,
  nodeId: string
): GranularityMenuItem[] {
  const registry = createGranularityRegistry(createPlotNodeGranularityCommands(handlers));
  return buildGranularityMenu(registry, 'plotNode').map((item) => ({
    ...item,
    run: () => {
      switch (item.id) {
        case 'plot.startDerivation':
          handlers.startDerivation?.(nodeId);
          break;
        case 'plot.draftChapter':
          handlers.draftChapter?.(nodeId);
          break;
        case 'plot.viewAnchors':
          handlers.viewAnchors?.(nodeId);
          break;
        default:
          break;
      }
    }
  }));
}
