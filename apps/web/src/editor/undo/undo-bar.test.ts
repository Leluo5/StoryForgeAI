import { parseDocument } from '@storyforge/editor-schema';
import type { Node } from 'prosemirror-model';
import { Transform } from 'prosemirror-transform';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildRevertSteps,
  canRevert,
  dismissUndoBar,
  pauseUndoBar,
  resetUndoBarForTest,
  resumeUndoBar,
  showUndoBar,
  subscribeUndoBar,
  UNDO_BAR_DURATION_MS,
  type UndoBarStateSnapshot,
  type UndoToken,
} from './undo-bar';

// ─────────────────────────── T31 撤销条单测 ───────────────────────────
// 覆盖：反向事务构造与还原、跨文档变更判定、
// 3s 自动过期、唯一性替换、悬停暂停/恢复（§3.13 + D26 + TC-ED-MENU-10）。

function makeDoc(text: string): Node {
  return parseDocument({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
}

/** 构造一个删除事务的 UndoToken（删除 " world"） */
function makeToken(): { token: UndoToken; before: Node; after: Node } {
  const before = makeDoc('hello world');
  const tr = new Transform(before);
  tr.delete(6, 12);
  const after = tr.doc;
  return { token: { label: '撤销删除', before, after, steps: tr.steps }, before, after };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetUndoBarForTest();
});

afterEach(() => {
  dismissUndoBar();
  resetUndoBarForTest();
  vi.useRealTimers();
});

describe('buildRevertSteps / canRevert（撤销还原与跨文档判定）', () => {
  it('反向步骤应用后还原到 before 文档', () => {
    const { token, before, after } = makeToken();
    const steps = buildRevertSteps(token);
    const redo = new Transform(after);
    for (const step of steps) redo.step(step);
    expect(redo.doc.eq(before)).toBe(true);
  });

  it('当前文档等于 before 时可撤销', () => {
    const { token, before, after } = makeToken();
    expect(canRevert(after, token)).toBe(true);
    expect(canRevert(before, token)).toBe(false);
  });

  it('文档被改动后不可撤销（TC-ED-MENU-10）', () => {
    const { token, after } = makeToken();
    const other = new Transform(after);
    other.insert(1, makeDoc('x').content.firstChild!.firstChild!);
    expect(canRevert(other.doc, token)).toBe(false);
  });
});

describe('撤销条状态机（§3.13）', () => {
  function latest(): UndoBarStateSnapshot {
    let snapshot: UndoBarStateSnapshot = { state: 'idle', token: null, remainingMs: UNDO_BAR_DURATION_MS };
    const unsub = subscribeUndoBar((s) => { snapshot = s; });
    unsub();
    return snapshot;
  }

  it('show 后进入 visible 并携带 token', () => {
    const { token } = makeToken();
    showUndoBar(token);
    const snap = latest();
    expect(snap.state).toBe('visible');
    expect(snap.token?.label).toBe('撤销删除');
  });

  it('3s 后自动过期（剩余 0）', () => {
    const { token } = makeToken();
    showUndoBar(token);
    vi.advanceTimersByTime(UNDO_BAR_DURATION_MS + 10);
    const snap = latest();
    expect(snap.state).toBe('expired');
    expect(snap.token).toBeNull();
  });

  it('唯一性：新动作替换旧条', () => {
    const a = makeToken();
    const b = makeToken();
    showUndoBar({ ...a.token, label: '撤销A' });
    showUndoBar({ ...b.token, label: '撤销B' });
    expect(latest().token?.label).toBe('撤销B');
  });

  it('悬停暂停计时，离开后继续并在剩余时长后过期', () => {
    const { token } = makeToken();
    showUndoBar(token);
    vi.advanceTimersByTime(1000);
    pauseUndoBar();
    expect(latest().state).toBe('paused');
    // 暂停期间越过原 3s 也不应过期
    vi.advanceTimersByTime(UNDO_BAR_DURATION_MS + 1000);
    expect(latest().state).toBe('paused');
    resumeUndoBar();
    expect(latest().state).toBe('visible');
    // 恢复后剩余约 2s，再走 2s 应过期
    vi.advanceTimersByTime(UNDO_BAR_DURATION_MS);
    expect(latest().state).toBe('expired');
  });
});
