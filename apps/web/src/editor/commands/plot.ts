import type { EditorView } from 'prosemirror-view';
import type { CommandAvailability, EditorCommand, EditorCommandContext, EditorCommandHost } from '../types';
import { anchorExcerpt } from '../../plot/plot-anchor';

// ───────────────────────────── 剧情锚点命令（M3c-4 T15） ─────────────────────────────
// 真源：02-技术方案 §6.4。
// 两条命令进入同一注册表（右键菜单 / 浮条 / 命令面板三入口共用，D12）：
// - 「关联到剧情节点」：把选区所在段落关联到剧情节点；
// - 「查看所属剧情节点」：按段落 pid 反查引用节点并定位。
// 无剧情树（宿主未标记 plotAnchorAvailable）时两条命令均不渲染（D22）。

export interface PlotSelectionBlock {
  pid: string;
  text: string;
}

/** 从当前选区向上找到承载块级 pid 的段落/标题 */
export function blockAtSelection(view: EditorView): PlotSelectionBlock | null {
  const { $from } = view.state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth);
    const pid: unknown = node.attrs.pid;
    if (typeof pid === 'string' && pid.length > 0) {
      return { pid, text: node.textContent };
    }
  }
  return null;
}

function availability(
  ctx: EditorCommandContext,
  callback: (host: EditorCommandHost) => boolean
): CommandAvailability {
  const host = ctx.host;
  if (!host?.plotAnchorAvailable || !callback(host)) return { available: false, hidden: true };
  if (!blockAtSelection(host.view)) return { available: false, reason: '光标需在正文段落内' };
  return { available: true };
}

/** 创建剧情锚点命令（工厂便于测试注入宿主） */
export function createPlotCommands(): EditorCommand[] {
  return [
    {
      id: 'plot.anchor',
      label: '关联到剧情节点',
      group: 'knowledge',
      aliases: ['剧情', '锚点', '关联段落'],
      when: (ctx) => availability(ctx, (host) => Boolean(host.openPlotAnchorComposer)),
      run: (ctx) => {
        const host = ctx.host;
        if (!host?.openPlotAnchorComposer) return false;
        const block = blockAtSelection(host.view);
        if (!block) return false;
        host.openPlotAnchorComposer({
          chapterId: host.chapterId,
          paragraphPid: block.pid,
          excerpt: anchorExcerpt(block.text)
        });
        return true;
      }
    },
    {
      id: 'plot.refs',
      label: '查看所属剧情节点',
      group: 'knowledge',
      aliases: ['剧情', '反查', '所属节点'],
      when: (ctx) => availability(ctx, (host) => Boolean(host.openPlotNodeRefs)),
      run: (ctx) => {
        const host = ctx.host;
        if (!host?.openPlotNodeRefs) return false;
        const block = blockAtSelection(host.view);
        if (!block) return false;
        host.openPlotNodeRefs({ chapterId: host.chapterId, paragraphPid: block.pid });
        return true;
      }
    }
  ];
}

export const plotCommands: readonly EditorCommand[] = createPlotCommands();
