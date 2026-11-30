import { describe, expect, it } from 'vitest';
import { menuCloseChain, resolveEscTarget, type EscLayer } from './esc';

describe('resolveEscTarget', () => {
  it('closes the topmost overlay when the stack is non-empty (§3.6 只消费最上层)', () => {
    const stack: EscLayer[] = [{ kind: 'overlay' }, { kind: 'menu-root' }];
    expect(resolveEscTarget(stack, true)).toEqual({ closeIndex: 0, exitFocusMode: false });
  });

  it('exits focus mode when there is no overlay and focus mode is on', () => {
    expect(resolveEscTarget([], true)).toEqual({ closeIndex: null, exitFocusMode: true });
  });

  it('does nothing when there is no overlay and focus mode is off', () => {
    expect(resolveEscTarget([], false)).toEqual({ closeIndex: null, exitFocusMode: false });
  });

  it('prefers the topmost layer over focus mode (浮层优先于焦点模式)', () => {
    const stack: EscLayer[] = [{ kind: 'ai-preview' }];
    expect(resolveEscTarget(stack, true)).toEqual({ closeIndex: 0, exitFocusMode: false });
  });
});

describe('menuCloseChain', () => {
  it('collapses the submenu before the root menu (§3.6 菜单子级 → 菜单一级)', () => {
    const stack: EscLayer[] = [{ kind: 'menu-sub' }, { kind: 'menu-root' }];
    expect(menuCloseChain(stack)).toEqual([{ kind: 'menu-root' }]);
  });

  it('collapses the root menu when only the root is open', () => {
    const stack: EscLayer[] = [{ kind: 'menu-root' }];
    expect(menuCloseChain(stack)).toEqual([]);
  });
});
