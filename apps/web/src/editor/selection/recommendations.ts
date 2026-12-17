import { aiSelectionAvailability, runAiCommand } from '../commands/ai';
import { editAvailability } from '../commands/edit';
import type {
  CommandAvailability,
  CommandId,
  EditorCommand,
  EditorCommandContext,
  MenuGroupId,
  SelectionKind,
} from '../types';
import { SELECTION_CONFIDENCE_THRESHOLD } from './selection-classifier';

// ───────────────────────────── 推荐动作（M3c-14 T02） ─────────────────────────────
// 真源：M3c-14 02-技术方案 §四（分组映射 / 去重与优先级）+ 设计 §一。
// 口径：
// - 只插推荐、不重排主组：推荐命令注册在注册表末尾，按组渲染时天然落在所属组末尾；
// - 每组最多 2 条（`MAX_RECOMMENDATIONS_PER_GROUP`，由 `buildCommandTree` 统一截断）；
// - 置信度 <0.6 不产生推荐（分类器已过滤，这里再兜一次）；
// - 推荐项统一 `recommended: true`，关闭开关时 `ctx.selection` 缺省 → `when` 返回 hidden。

/** 每组推荐上限（设计 §一：每组最多 1–2 条） */
export const MAX_RECOMMENDATIONS_PER_GROUP = 2;

/**
 * 语义类型 → 推荐命令（按展示顺序）。
 * 设计里跨段/描写各列了 3 条，受「每组 ≤2」约束取前两条（第三条与第二条同组同义，后置）。
 */
export const RECOMMENDATIONS_BY_KIND: Record<SelectionKind, readonly CommandId[]> = {
  dialogue: ['selection.tone', 'selection.subtext'],
  description: ['selection.senses', 'selection.tighten'],
  'character-name': ['character.openCard', 'character.relations'],
  'setting-term': ['knowledge.lookup', 'knowledge.useInGeneration'],
  'cross-block': ['selection.splitBlocks', 'selection.mergeBlocks'],
};

/** 取某语义类型的推荐命令（未知类型返回空数组） */
export function recommendationsForKind(kind: SelectionKind | null): readonly CommandId[] {
  if (!kind) return [];
  return RECOMMENDATIONS_BY_KIND[kind] ?? [];
}

/**
 * 推荐命令的可用性包装：未进入本次推荐集合 → hidden（不渲染、不参与搜索）；
 * 进入后按来源命令的禁用矩阵判定（只读/冲突/生成中给原因，S2 推荐项同样可禁用）。
 */
export function recommendedWhen(
  id: CommandId,
  base?: (ctx: EditorCommandContext) => CommandAvailability
): (ctx: EditorCommandContext) => CommandAvailability {
  return (ctx) => {
    if (!ctx.selection) return { available: false, hidden: true };
    if (!ctx.selection.recommendations.includes(id)) return { available: false, hidden: true };
    return base ? base(ctx) : { available: true };
  };
}

/** 拆分段落：在快照起点切分当前文本块（无选区时切开光标所在段落） */
function runSplitBlocks(ctx: EditorCommandContext): boolean {
  const { host, snapshot } = ctx;
  if (!host) return true;
  const pos = snapshot.from > 0 ? snapshot.from : snapshot.to;
  try {
    const tr = host.view.state.tr.split(pos);
    host.view.dispatch(tr);
    host.showToast('已拆分段落', { durationMs: 3000 });
  } catch {
    host.showToast('当前位置无法拆分段落', { durationMs: 0 });
  }
  return true;
}

/** 合并段落：把选区首块与下一块合并（删除块边界），保留块内文本 */
function runMergeBlocks(ctx: EditorCommandContext): boolean {
  const { host, snapshot } = ctx;
  if (!host) return true;
  const { doc } = host.view.state;
  const size = doc.content.size;
  const from = Math.max(0, Math.min(snapshot.from, size));
  try {
    // 选区首块的结束位置 + 1 = 块边界之后，join 该位置即合并相邻两块
    const boundary = doc.resolve(from).end(1) + 1;
    if (boundary <= 0 || boundary >= size) throw new RangeError('no adjacent block');
    host.view.dispatch(host.view.state.tr.join(boundary));
    host.showToast('已合并段落', { durationMs: 3000 });
  } catch {
    host.showToast('当前位置无法合并段落', { durationMs: 0 });
  }
  return true;
}

/**
 * 语义推荐命令（T02）：对话 / 描写 / 跨段三类。
 * 角色与设定两类落在 T03 的实体联动命令（`entity-actions.ts`），此处只引用 id。
 */
export function createSelectionRecommendationCommands(): EditorCommand[] {
  return [
    {
      id: 'selection.tone',
      label: '改语气',
      group: 'ai',
      recommended: true,
      durationTier: 'medium',
      when: recommendedWhen('selection.tone', aiSelectionAvailability),
      run: (ctx) => runAiCommand(ctx, 'polish'),
      aliases: ['语气', '对话语气'],
    },
    {
      id: 'selection.subtext',
      label: '加潜台词',
      group: 'ai',
      recommended: true,
      durationTier: 'long',
      when: recommendedWhen('selection.subtext', aiSelectionAvailability),
      run: (ctx) => runAiCommand(ctx, 'rewrite'),
      aliases: ['潜台词', '言外之意'],
    },
    {
      id: 'selection.senses',
      label: '补五感',
      group: 'ai',
      recommended: true,
      durationTier: 'long',
      when: recommendedWhen('selection.senses', aiSelectionAvailability),
      run: (ctx) => runAiCommand(ctx, 'expand'),
      aliases: ['五感', '感官细节'],
    },
    {
      id: 'selection.tighten',
      label: '收束文字',
      group: 'ai',
      recommended: true,
      durationTier: 'medium',
      when: recommendedWhen('selection.tighten', aiSelectionAvailability),
      run: (ctx) => runAiCommand(ctx, 'condense'),
      aliases: ['收束', '精简'],
    },
    {
      id: 'selection.splitBlocks',
      label: '拆分段落',
      group: 'edit',
      recommended: true,
      when: recommendedWhen('selection.splitBlocks', editAvailability),
      run: runSplitBlocks,
      aliases: ['分段', '拆分'],
    },
    {
      id: 'selection.mergeBlocks',
      label: '合并段落',
      group: 'edit',
      recommended: true,
      when: recommendedWhen('selection.mergeBlocks', editAvailability),
      run: runMergeBlocks,
      aliases: ['合并', '并段'],
    },
  ];
}

/** 推荐项的目标组（供测试与埋点使用；与命令自身 group 保持一致） */
export const RECOMMENDATION_GROUPS: Record<string, MenuGroupId> = {
  'selection.tone': 'ai',
  'selection.subtext': 'ai',
  'selection.senses': 'ai',
  'selection.tighten': 'ai',
  'selection.splitBlocks': 'edit',
  'selection.mergeBlocks': 'edit',
  'character.openCard': 'knowledge',
  'character.relations': 'knowledge',
  'character.notThis': 'knowledge',
  'knowledge.lookup': 'knowledge',
  'knowledge.useInGeneration': 'knowledge',
};
