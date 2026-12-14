import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ChapterHook } from '@storyforge/contracts';
import {
  HOOK_STATUS_LABEL,
  HOOK_TYPE_ABBR,
  HOOK_TYPE_LABEL,
  HookBadge,
  nextHookTransitions,
  strengthLabel
} from './plot-hooks-shared';

const now = new Date().toISOString();

function hook(overrides: Partial<ChapterHook> = {}): ChapterHook {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    chapter_id: '22222222-2222-4222-8222-222222222222',
    slot: 1,
    hook_type: 'info_gap',
    strength: 2,
    status: 'planned',
    payoff_chapter_id: null,
    note: '',
    created_at: now,
    updated_at: now,
    ...overrides
  };
}

describe('hook display constants', () => {
  it('maps every hook type and status to Chinese', () => {
    expect(HOOK_TYPE_LABEL).toEqual({
      info_gap: '信息差', crisis: '危机', emotion: '情感', twist: '反转', other: '其他'
    });
    expect(HOOK_STATUS_LABEL).toEqual({
      planned: '计划中', planted: '已埋设', paid: '已回收', dropped: '已放弃'
    });
    expect(HOOK_TYPE_ABBR.info_gap).toBe('信');
  });

  it('labels strength as 弱/中/强', () => {
    expect(strengthLabel(1)).toBe('弱');
    expect(strengthLabel(2)).toBe('中');
    expect(strengthLabel(3)).toBe('强');
  });
});

describe('nextHookTransitions (状态机，与 T02 service.assertTransition 一致)', () => {
  it('planned → planted / dropped', () => {
    expect(nextHookTransitions({ status: 'planned' })).toEqual([
      { status: 'planted', confirm: false },
      { status: 'dropped', confirm: false }
    ]);
  });

  it('planted → paid / dropped', () => {
    expect(nextHookTransitions({ status: 'planted' })).toEqual([
      { status: 'paid', confirm: false },
      { status: 'dropped', confirm: false }
    ]);
  });

  it('paid / dropped → planted with confirm', () => {
    expect(nextHookTransitions({ status: 'paid' })).toEqual([{ status: 'planted', confirm: true }]);
    expect(nextHookTransitions({ status: 'dropped' })).toEqual([{ status: 'planted', confirm: true }]);
  });
});

describe('HookBadge', () => {
  it('renders abbreviation and strength dots', () => {
    const { container } = render(<HookBadge hook={hook()} />);
    expect(container.querySelector('.hook-badge__abbr')?.textContent).toBe('信');
    expect(container.querySelectorAll('.hook-badge__dot')).toHaveLength(2);
  });

  it('marks dropped hooks visually', () => {
    const { container } = render(<HookBadge hook={hook({ status: 'dropped' })} />);
    expect(container.querySelector('.hook-badge')?.getAttribute('data-hook-status')).toBe('dropped');
  });

  it('exposes type and status via data attributes for styling', () => {
    const { container } = render(<HookBadge hook={hook({ hook_type: 'twist' })} />);
    expect(container.querySelector('.hook-badge')?.getAttribute('data-hook-type')).toBe('twist');
  });

  it('shows a descriptive title tooltip', () => {
    render(<HookBadge hook={hook({ hook_type: 'crisis', strength: 3, status: 'planted' })} />);
    expect(screen.getByTitle('危机 · 强 · 已埋设')).toBeInTheDocument();
  });
});
