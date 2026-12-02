import { describe, expect, it } from 'vitest';
import { placeMenu, placeSubmenu, PLACEMENT_ORDER, VIEWPORT_MARGIN, type AnchorRect } from './place-menu';

const viewport = { width: 1280, height: 800 };
const size = { width: 240, height: 320 };

describe('placeMenu', () => {
  it('places bottom-start by default (菜单左上角对齐锚点右下, §3.2 第 2 条)', () => {
    const anchor: AnchorRect = { top: 300, bottom: 330, left: 200, right: 500 };
    const pos = placeMenu(anchor, size, viewport);
    expect(pos).toEqual({ top: 330, left: 200, placement: 'bottom-start' });
  });

  it('flips to top-start when there is no space below (§3.2 第 3 条)', () => {
    const anchor: AnchorRect = { top: 700, bottom: 730, left: 200, right: 500 };
    const pos = placeMenu(anchor, size, viewport);
    expect(pos.placement).toBe('top-start');
    expect(pos.top).toBe(700 - 320);
    expect(pos.left).toBe(200);
  });

  it('falls to bottom-end when there is no space to the right', () => {
    const anchor: AnchorRect = { top: 100, bottom: 130, left: 1100, right: 1200 };
    const pos = placeMenu(anchor, size, viewport);
    expect(pos.placement).toBe('bottom-end');
    expect(pos.left).toBe(1200 - 240);
    expect(pos.top).toBe(130);
  });

  it('falls to top-end when both bottom and right are constrained', () => {
    const anchor: AnchorRect = { top: 720, bottom: 760, left: 1150, right: 1250 };
    const pos = placeMenu(anchor, size, viewport);
    expect(pos.placement).toBe('top-end');
    expect(pos.left).toBe(1250 - 240);
    expect(pos.top).toBe(720 - 320);
  });

  it('clamps to the viewport when every direction overflows (§3.2 第 4 条: 8px 边距)', () => {
    const hugeSize = { width: 3000, height: 3000 };
    const anchor: AnchorRect = { top: 100, bottom: 130, left: 100, right: 500 };
    const pos = placeMenu(anchor, hugeSize, viewport);
    expect(pos.top).toBe(VIEWPORT_MARGIN);
    expect(pos.left).toBe(VIEWPORT_MARGIN);
  });

  it('clamps around the anchor when every direction overflows but the menu itself fits', () => {
    const anchor: AnchorRect = { top: 760, bottom: 790, left: 1270, right: 1280 };
    const pos = placeMenu(anchor, size, viewport);
    expect(pos.placement).toBe('bottom-start');
    expect(pos.top).toBe(viewport.height - size.height - VIEWPORT_MARGIN);
    expect(pos.left).toBe(viewport.width - size.width - VIEWPORT_MARGIN);
  });

  it('tries the documented order (bottom-start → top-start → bottom-end → top-end)', () => {
    expect(PLACEMENT_ORDER).toEqual(['bottom-start', 'top-start', 'bottom-end', 'top-end']);
  });

  it('clamps a menu that is taller than the viewport to stay within bounds', () => {
    const tallSize = { width: 240, height: 900 };
    const anchor: AnchorRect = { top: 0, bottom: 0, left: 0, right: 240 };
    const pos = placeMenu(anchor, tallSize, viewport);
    expect(pos.top).toBe(VIEWPORT_MARGIN);
    expect(pos.left).toBe(VIEWPORT_MARGIN);
  });
});

describe('placeSubmenu', () => {
  it('expands to the right by default (§3.2 第 6 条)', () => {
    const parentRect: AnchorRect = { top: 100, bottom: 132, left: 300, right: 540 };
    const pos = placeSubmenu(parentRect, size, viewport);
    expect(pos).toEqual({ top: 100, left: 540, placement: 'bottom-start' });
  });

  it('flips to the left when right space is insufficient (§3.2 第 6 条)', () => {
    const parentRect: AnchorRect = { top: 100, bottom: 132, left: 1000, right: 1240 };
    const pos = placeSubmenu(parentRect, size, viewport);
    expect(pos.placement).toBe('top-start');
    expect(pos.left).toBe(1000 - 240);
    expect(pos.top).toBe(100);
  });
});
