// 布局引擎单测：断点 / 480 硬下限 / ①→④ 退让顺序 / layoutMode / 焦点模式
// 真源：跨面协议 §二 §三；布局避让 §一 §三 §七；验收用例 TC-LAY-001~003。

import { describe, expect, it } from 'vitest';
import {
  EDITOR_MIN_WIDTH,
  LAYOUT_MODE_STORAGE_KEY,
  layoutBandOf,
  planWorkbenchLayout,
  readLayoutMode,
  writeLayoutMode,
  type LayoutRequest,
  type LayoutStorage,
  type RetreatStep
} from './layout-plan';

/** 逼近真实工作台：左侧共享导航工具栏 64px，左栏 264，右栏 280 */
const SHELL = 64;
const LEFT = 264;
const RIGHT = 280;

function plan(overrides: Partial<LayoutRequest> = {}) {
  return planWorkbenchLayout({
    viewportWidth: 1440,
    shellWidth: SHELL,
    left: 'expanded',
    right: 'expanded',
    leftWidth: LEFT,
    rightWidth: RIGHT,
    ...overrides
  });
}

const STEP_ORDER: RetreatStep[] = ['right_strip', 'left_strip', 'right_overlay', 'left_overlay'];

describe('layoutBandOf 断点', () => {
  it('1440 / 1280 为分界，边界值归入更高一档', () => {
    expect(layoutBandOf(1600)).toBe('wide');
    expect(layoutBandOf(1440)).toBe('wide');
    expect(layoutBandOf(1439)).toBe('mid');
    expect(layoutBandOf(1280)).toBe('mid');
    expect(layoutBandOf(1279)).toBe('narrow');
    expect(layoutBandOf(375)).toBe('narrow');
  });
});

describe('planWorkbenchLayout 断点策略', () => {
  it('≥1440：左右同时并排，编辑器实宽满足 480', () => {
    const result = plan({ viewportWidth: 1440 });
    expect(result.band).toBe('wide');
    expect(result.left).toBe('docked');
    expect(result.right).toBe('docked');
    expect(result.leftFootprint).toBe(LEFT);
    expect(result.rightFootprint).toBe(RIGHT);
    expect(result.editorWidth).toBe(1440 - SHELL - LEFT - RIGHT);
    expect(result.steps).toEqual([]);
    expect(result.meetsMinimum).toBe(true);
  });

  it('1280–1439：互斥并排（左栏加宽到知识库 380 时按 ① 收右栏条带）', () => {
    const roomy = plan({ viewportWidth: 1280 });
    expect(roomy.band).toBe('mid');
    expect(roomy.left).toBe('docked');
    expect(roomy.right).toBe('docked');
    expect(roomy.steps).toEqual([]);

    const tight = plan({ viewportWidth: 1280, leftWidth: 380, rightWidth: 360 });
    expect(tight.steps).toEqual(['right_strip']);
    expect(tight.right).toBe('strip');
    expect(tight.rightFootprint).toBe(48);
    expect(tight.editorWidth).toBeGreaterThanOrEqual(EDITOR_MIN_WIDTH);
  });

  it('<1280：右面板优先 overlay，不长期占文档流（TC-LAY-002）', () => {
    const result = plan({ viewportWidth: 1279 });
    expect(result.band).toBe('narrow');
    expect(result.right).toBe('overlay');
    expect(result.rightFootprint).toBe(0);
    expect(result.policySteps).toEqual(['right_overlay']);
    expect(result.steps).toEqual([]);
    expect(result.editorWidth).toBe(1279 - SHELL - LEFT);

    // 1024 落在 TC-LAY-002 的 <1280 区间：右栏浮层，编辑器不再被挤到 480 以下
    const legacy = plan({ viewportWidth: 1024 });
    expect(legacy.band).toBe('narrow');
    expect(legacy.right).toBe('overlay');
    expect(legacy.editorWidth).toBe(1024 - SHELL - LEFT);
  });

  it('右栏收起/隐藏时不产生退让步骤', () => {
    const collapsed = plan({ viewportWidth: 1024, right: 'collapsed' });
    expect(collapsed.right).toBe('closed');
    expect(collapsed.steps).toEqual([]);
    expect(collapsed.editorWidth).toBe(1024 - SHELL - LEFT);
    const hidden = plan({ viewportWidth: 1024, left: 'hidden', right: 'collapsed' });
    expect(hidden.left).toBe('closed');
    expect(hidden.editorWidth).toBe(1024 - SHELL);
  });

  it('知识库抽屉让路：右栏意图为 strip 时直接落条带（TC-LAY-001）', () => {
    const result = plan({ viewportWidth: 1280, right: 'strip' });
    expect(result.right).toBe('strip');
    expect(result.rightFootprint).toBe(48);
    expect(result.steps).toEqual([]);
  });
});

describe('①→④ 分步退让', () => {
  it('768：右栏先 overlay，再按 ② 收左栏仅图标，不跳步', () => {
    const result = plan({ viewportWidth: 768 });
    expect(result.policySteps).toEqual(['right_overlay']);
    expect(result.steps).toEqual(['left_strip']);
    expect(result.left).toBe('strip');
    expect(result.leftFootprint).toBe(44);
    expect(result.editorWidth).toBe(768 - SHELL - 44);
    expect(result.meetsMinimum).toBe(true);
  });

  it('375：两级 overlay 全用尽后编辑器取满可用宽（视口本身不足 480）', () => {
    const result = plan({ viewportWidth: 375 });
    expect(result.steps).toEqual(['left_strip', 'left_overlay']);
    expect(result.left).toBe('overlay');
    expect(result.right).toBe('overlay');
    expect(result.editorWidth).toBe(375 - SHELL);
    expect(result.meetsMinimum).toBe(false);
  });

  it('钉住右栏时由左栏承担退让（跨面协议 §八 #1）', () => {
    const result = plan({ viewportWidth: 1280, leftWidth: 380, rightWidth: 360, pinned: 'right' });
    expect(result.steps).toEqual(['left_strip']);
    expect(result.right).toBe('docked');
    expect(result.left).toBe('strip');
    expect(result.editorWidth).toBeGreaterThanOrEqual(EDITOR_MIN_WIDTH);
  });

  it('任何组合的退让步骤都是 ①→④ 的子序列（不跳步、不回头）', () => {
    for (let width = 360; width <= 1920; width += 20) {
      for (const left of ['expanded', 'collapsed', 'hidden'] as const) {
        for (const right of ['expanded', 'strip', 'collapsed'] as const) {
          const result = plan({ viewportWidth: width, left, right });
          let cursor = -1;
          for (const step of result.steps) {
            const index = STEP_ORDER.indexOf(step);
            expect(index, `${width}/${left}/${right} 出现未知步骤 ${step}`).toBeGreaterThanOrEqual(0);
            expect(index, `${width}/${left}/${right} 步骤顺序错误：${result.steps.join(',')}`).toBeGreaterThan(cursor);
            cursor = index;
          }
        }
      }
    }
  });
});

describe('480px 硬下限（H1）', () => {
  it('可用宽 ≥480 时，任何意图组合的编辑器实宽都不低于 480', () => {
    for (let width = 544; width <= 1920; width += 8) {
      for (const left of ['expanded', 'collapsed', 'hidden'] as const) {
        for (const right of ['expanded', 'strip', 'collapsed'] as const) {
          for (const layoutMode of ['auto', 'dock', 'overlay'] as const) {
            const result = plan({ viewportWidth: width, left, right, layoutMode });
            expect(
              result.editorWidth,
              `viewport=${width} left=${left} right=${right} mode=${layoutMode}`
            ).toBeGreaterThanOrEqual(EDITOR_MIN_WIDTH);
            expect(result.meetsMinimum).toBe(true);
          }
        }
      }
    }
  });

  it('可用宽 <480 时把两侧全部让出，编辑器取满可用宽', () => {
    const result = plan({ viewportWidth: 480 + SHELL - 1 });
    expect(result.left).toBe('overlay');
    expect(result.right).toBe('overlay');
    expect(result.editorWidth).toBe(479);
    expect(result.meetsMinimum).toBe(false);
  });

  it('焦点模式两侧收条带且不占文档流，编辑器取满可用宽', () => {
    const result = plan({ viewportWidth: 1280, focusMode: true });
    expect(result.left).toBe('strip');
    expect(result.right).toBe('strip');
    expect(result.steps).toEqual(['left_strip', 'right_strip']);
    expect(result.editorWidth).toBe(1280 - SHELL);
    expect(result.meetsMinimum).toBe(true);
  });
});

describe('layoutMode（作者偏好）', () => {
  it('overlay：任何宽度右栏都用浮层', () => {
    const result = plan({ viewportWidth: 1920, layoutMode: 'overlay' });
    expect(result.right).toBe('overlay');
    expect(result.policySteps).toEqual(['right_overlay']);
    expect(result.steps).toEqual([]);
    expect(result.editorWidth).toBe(1920 - SHELL - LEFT);
  });

  it('dock：窄屏也强制并排，若仍不足 480 再由 ③ 兜底为浮层', () => {
    const docked = plan({ viewportWidth: 1100, layoutMode: 'dock' });
    expect(docked.band).toBe('narrow');
    expect(docked.right).toBe('docked');
    expect(docked.editorWidth).toBe(1100 - SHELL - LEFT - RIGHT);
    expect(docked.steps).toEqual([]);

    // 700 宽：①② 都收完后仍不足 480，按 ③ 把右栏转浮层
    const forced = plan({ viewportWidth: 600, layoutMode: 'dock' });
    expect(forced.steps).toEqual(['right_strip', 'left_strip', 'right_overlay']);
    expect(forced.editorWidth).toBeGreaterThanOrEqual(EDITOR_MIN_WIDTH);
  });

  it('auto：窄屏自动浮层（默认值）', () => {
    expect(plan({ viewportWidth: 1100 }).layoutMode).toBe('auto');
    expect(plan({ viewportWidth: 1100 }).right).toBe('overlay');
  });
});

describe('layoutMode 持久化（wb.right.layoutMode）', () => {
  function memoryStorage(initial?: Record<string, string>): LayoutStorage & { data: Map<string, string> } {
    const data = new Map(Object.entries(initial ?? {}));
    return {
      data,
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => { data.set(key, value); }
    };
  }

  it('缺省 auto；合法值原样读回；非法值回落 auto', () => {
    const store = memoryStorage();
    expect(readLayoutMode(store)).toBe('auto');
    writeLayoutMode('dock', store);
    expect(store.data.get(LAYOUT_MODE_STORAGE_KEY)).toBe('dock');
    expect(readLayoutMode(store)).toBe('dock');
    store.data.set(LAYOUT_MODE_STORAGE_KEY, 'floating');
    expect(readLayoutMode(store)).toBe('auto');
  });

  it('写入非法值被忽略；存储抛错时读回落 auto', () => {
    const store = memoryStorage({ [LAYOUT_MODE_STORAGE_KEY]: 'overlay' });
    writeLayoutMode('bogus' as never, store);
    expect(store.data.get(LAYOUT_MODE_STORAGE_KEY)).toBe('overlay');

    const throwing: LayoutStorage = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); }
    };
    expect(readLayoutMode(throwing)).toBe('auto');
    expect(() => writeLayoutMode('auto', throwing)).not.toThrow();
  });
});
