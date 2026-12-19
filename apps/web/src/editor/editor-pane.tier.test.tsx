import { forwardRef, useImperativeHandle } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ProseMirrorNode } from '@storyforge/contracts';
import { createEmptyDocument } from '@storyforge/editor-schema';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorPane } from './editor-pane';
import type { ProseMirrorEditorHandle, ProseMirrorEditorProps } from './prosemirror-editor';
import type { DecorationTier } from './decorations/tier';

// ───────────────────────────── T08 状态栏 tier 联动 ─────────────────────────────
// 断言：编辑器经 onDecorationsTierChange 上报档位 → EditorPane 持有 tier 状态 → 状态栏展示；
// 状态栏「性能模式/恢复装饰」→ editorRef.setTier/restoreTier → 编辑器上报 → 状态栏回显。

// mock ProseMirrorEditor：捕获 onDecorationsTierChange，句柄 setTier/restoreTier 经回调回灌，
// 聚焦 EditorPane 的 tier 状态传递与模式切换重置，不依赖真实 FSM/rAF。
let capturedTierChange: ((tier: DecorationTier) => void) | undefined;
let mockEditorHandle: ProseMirrorEditorHandle;
let mountCount = 0;

vi.mock('./prosemirror-editor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./prosemirror-editor')>();
  const React = await import('react');
  const MockEditor = React.forwardRef<ProseMirrorEditorHandle, ProseMirrorEditorProps>(
    function MockEditor(props, ref) {
      React.useImperativeHandle(ref, () => ({
        getView: () => undefined,
        focusAt: () => {},
        focusDecoration: () => {},
        setTier: (tier) => capturedTierChange?.(tier),
        restoreTier: () => capturedTierChange?.('L0'),
        scrollToPos: () => {},
        applyPendingPaste: () => true,
        cancelPendingPaste: () => {}
      }));
      React.useEffect(() => {
        mountCount += 1;
        // 模拟真实编辑器挂载后首帧上报 L0。
        capturedTierChange = props.onDecorationsTierChange;
        props.onDecorationsTierChange?.('L0');
      }, []);
      return React.createElement('div', { 'data-testid': 'mock-prosemirror-editor' });
    }
  );
  return { ...actual, ProseMirrorEditor: MockEditor };
});

beforeEach(() => {
  capturedTierChange = undefined;
  mountCount = 0;
});

describe('EditorPane 装饰档位联动（T08）', () => {
  it('编辑器上报档位 → 状态栏展示；手动控制经句柄转发 → 状态栏回显', async () => {
    const user = userEvent.setup();
    render(
      <EditorPane
        initialDocument={createEmptyDocument()}
        readOnly={false}
        onDocument={vi.fn()}
        onMarkdownDraft={vi.fn().mockResolvedValue(undefined)}
      />
    );

    // 挂载后上报 L0：状态栏显示「完整」档位徽标（title 文案为 L0 detail）。
    await waitFor(() => expect(screen.getByTitle(/装饰级别：全部装饰正常显示/)).toBeTruthy());
    expect(screen.getByText('完整')).toBeTruthy();

    // 点「性能模式」→ editorRef.setTier('L3') → mock 回调上报 L3 → 状态栏切「性能模式」。
    await user.click(screen.getByRole('button', { name: '开启性能模式' }));
    await waitFor(() => expect(screen.getByText('性能模式')).toBeTruthy());

    // 点「恢复装饰」→ editorRef.restoreTier() → 上报 L0 → 状态栏回「完整」。
    await user.click(screen.getByRole('button', { name: '手动恢复装饰' }));
    await waitFor(() => expect(screen.getByText('完整')).toBeTruthy());
  });

  it('模式切换重置装饰档位为 L0（Markdown 卸载编辑器、富文本重建）', async () => {
    const user = userEvent.setup();
    render(
      <EditorPane
        initialDocument={createEmptyDocument()}
        readOnly={false}
        onDocument={vi.fn()}
        onMarkdownDraft={vi.fn().mockResolvedValue(undefined)}
      />
    );
    await waitFor(() => expect(mountCount).toBe(1));

    // 先升到 L3：状态栏显示性能模式。
    await user.click(screen.getByRole('button', { name: '开启性能模式' }));
    await waitFor(() => expect(screen.getByText('性能模式')).toBeTruthy());

    // 切 Markdown：EditorPane 重置档位为 L0（状态栏回「完整」），mock 卸载。
    await user.click(screen.getByRole('button', { name: 'Markdown' }));
    await waitFor(() => expect(screen.getByText('完整')).toBeTruthy());

    // 切回富文本：ProseMirrorEditor 重新挂载并上报 L0。
    await user.click(screen.getByRole('button', { name: '富文本' }));
    await waitFor(() => expect(mountCount).toBe(2));
    await waitFor(() => expect(screen.getByText('完整')).toBeTruthy());
  });
});

// 消除未使用类型告警（ProseMirrorNode 仅作类型占位）
void (null as ProseMirrorNode | null);
