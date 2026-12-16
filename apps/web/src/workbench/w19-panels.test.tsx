import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RhythmFooter } from './rhythm-footer';
import { SessionRestoreDialog } from './session-restore-dialog';

describe('RhythmFooter (W19 T07)', () => {
  it('renders session words, focus time, revision density and target progress', () => {
    render(<RhythmFooter baselineWords={1000} currentWords={2500} focusStartedAt={Date.now() - 90_000}
      pendingRevisions={3} wordTarget={5000} />);
    expect(screen.getByText('本次 1500 字')).toBeInTheDocument();
    expect(screen.getByText('修订密度 1.2/千字')).toBeInTheDocument();
    expect(screen.getByText('目标 50%')).toBeInTheDocument();
    expect(screen.getByText(/专注/)).toBeInTheDocument();
  });

  it('shows 未设目标 when no target exists', () => {
    render(<RhythmFooter baselineWords={0} currentWords={10} focusStartedAt={Date.now()} pendingRevisions={0} wordTarget={0} />);
    expect(screen.getByText('目标 未设目标')).toBeInTheDocument();
  });
});

describe('SessionRestoreDialog (W19 T06)', () => {
  it('offers restore or dismiss without touching unsaved content', () => {
    const onRestore = vi.fn();
    const onDismiss = vi.fn();
    render(<SessionRestoreDialog
      session={{
        workId: 'w1', chapterId: 'c1', leftWidth: 264, rightWidth: 280, leftCollapsed: false, rightCollapsed: false,
        leftTab: 'chapters', rightPanel: 'chapter', scrollTop: 0, cursor: null, savedAt: '2026-12-17T02:00:00.000Z'
      }}
      onRestore={onRestore} onDismiss={onDismiss}
    />);
    screen.getByRole('button', { name: '恢复布局' }).click();
    expect(onRestore).toHaveBeenCalled();
    screen.getByRole('button', { name: '不恢复' }).click();
    expect(onDismiss).toHaveBeenCalled();
  });
});
