import { describe, expect, it, vi } from 'vitest';
import type { EditorView } from 'prosemirror-view';
import type { EditorCommandContext, EditorCommandHost } from '../types';
import { blockAtSelection, createPlotCommands } from './plot';

const pid = '11111111-1111-4111-8111-111111111111';

function fakeView(paragraphPid: string | null, text = '第一段正文'): EditorView {
  return {
    state: {
      selection: {
        $from: {
          depth: 1,
          node: () => ({ attrs: { pid: paragraphPid }, textContent: text })
        }
      }
    }
  } as unknown as EditorView;
}

function context(host: Partial<EditorCommandHost>): EditorCommandContext {
  return {
    snapshot: { from: 1, to: 2, text: '第一段', baseVersion: 1 },
    readonly: false,
    saveState: 'saved',
    aiTaskRunning: false,
    capabilities: { knowledge: false, recommend: false, roleMarks: false, aiMenu: false },
    params: {},
    host: host as EditorCommandHost
  };
}

function command(id: 'plot.anchor' | 'plot.refs') {
  const found = createPlotCommands().find((item) => item.id === id);
  if (!found) throw new Error(`缺少命令 ${id}`);
  return found;
}

describe('剧情锚点命令', () => {
  it('无剧情树时两条命令均不渲染（D22）', () => {
    const host = { view: fakeView(pid), chapterId: 'c1', plotAnchorAvailable: false };
    expect(command('plot.anchor').when?.(context(host))).toEqual({ available: false, hidden: true });
    expect(command('plot.refs').when?.(context(host))).toEqual({ available: false, hidden: true });
  });

  it('宿主未接线回调时隐藏', () => {
    const host = { view: fakeView(pid), chapterId: 'c1', plotAnchorAvailable: true };
    expect(command('plot.anchor').when?.(context(host))).toEqual({ available: false, hidden: true });
  });

  it('光标不在段落时禁用并说明原因', () => {
    const host = {
      view: fakeView(null), chapterId: 'c1', plotAnchorAvailable: true,
      openPlotAnchorComposer: vi.fn(), openPlotNodeRefs: vi.fn()
    };
    expect(command('plot.anchor').when?.(context(host))).toEqual({ available: false, reason: '光标需在正文段落内' });
  });

  it('「关联到剧情节点」回传章节、pid 与截断摘要', () => {
    const openPlotAnchorComposer = vi.fn();
    const host = {
      view: fakeView(pid, '字'.repeat(200)), chapterId: 'c1', plotAnchorAvailable: true,
      openPlotAnchorComposer
    };
    expect(command('plot.anchor').when?.(context(host))).toEqual({ available: true });
    expect(command('plot.anchor').run(context(host))).toBe(true);
    const payload = openPlotAnchorComposer.mock.calls[0]![0] as { chapterId: string; paragraphPid: string; excerpt: string };
    expect(payload.chapterId).toBe('c1');
    expect(payload.paragraphPid).toBe(pid);
    expect(payload.excerpt.length).toBe(120);
  });

  it('「查看所属剧情节点」回传章节与 pid', () => {
    const openPlotNodeRefs = vi.fn();
    const host = {
      view: fakeView(pid), chapterId: 'c1', plotAnchorAvailable: true, openPlotNodeRefs
    };
    expect(command('plot.refs').run(context(host))).toBe(true);
    expect(openPlotNodeRefs).toHaveBeenCalledWith({ chapterId: 'c1', paragraphPid: pid });
  });

  it('blockAtSelection 从选区块向上找 pid', () => {
    expect(blockAtSelection(fakeView(pid))).toEqual({ pid, text: '第一段正文' });
  });
});
