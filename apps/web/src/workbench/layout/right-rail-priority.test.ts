// 右栏五级优先级单测：生成态 / 确认条 / 角色详情 / 推荐 / 空态
// 真源：布局避让 §五 优先级表；跨面协议 §六「生成开始不抢占当前面板」。

import { describe, expect, it } from 'vitest';
import { planRightRail, type RightRailInput } from './right-rail-priority';

function input(overrides: Partial<RightRailInput> = {}): RightRailInput {
  return {
    generating: false,
    failed: false,
    extrasCount: 0,
    explicitCharacterId: null,
    recommendAvailable: true,
    requestedPanel: 'recommend',
    ...overrides
  };
}

describe('planRightRail 五级优先级', () => {
  it('① 生成中压过其余一切，②确认条与③角色详情依次排在其下', () => {
    const plan = planRightRail(input({
      generating: true,
      extrasCount: 2,
      explicitCharacterId: 'character-1',
      requestedPanel: 'recommend'
    }));
    expect(plan.status).toBe('generating');
    expect(plan.showExtras).toBe(true);
    expect(plan.body).toBe('role');
    expect(plan.slots).toEqual(['status', 'extras', 'role']);
  });

  it('生成失败按 ① 错误提示处理；忽略后不再占用状态槽', () => {
    expect(planRightRail(input({ failed: true })).status).toBe('error');
    expect(planRightRail(input({ failed: false })).status).toBeNull();
  });

  it('没有已加入生成条目时不渲染确认条', () => {
    const plan = planRightRail(input({ extrasCount: 0 }));
    expect(plan.showExtras).toBe(false);
    expect(plan.slots).toEqual(['recommend']);
  });

  it('③ 用户显式打开的角色详情压过 ④ 推荐列表', () => {
    const plan = planRightRail(input({ explicitCharacterId: 'character-1', requestedPanel: 'recommend' }));
    expect(plan.body).toBe('role');
    expect(plan.slots).toEqual(['role']);
  });

  it('③ 不抢占用户显式选择的生成/待处理/知识身份', () => {
    for (const panel of ['ai', 'pending', 'knowledge'] as const) {
      const plan = planRightRail(input({ explicitCharacterId: 'character-1', requestedPanel: panel }));
      expect(plan.body).toBe(panel);
      expect(plan.slots).toEqual(['panel']);
    }
  });

  it('④ 推荐不可用时落到 ⑤ 空态占位', () => {
    const plan = planRightRail(input({ recommendAvailable: false }));
    expect(plan.body).toBe('empty');
    expect(plan.slots).toEqual(['empty']);
  });

  it('④ 推荐可用且无更高优先级时正文为推荐', () => {
    expect(planRightRail(input()).body).toBe('recommend');
  });
});
