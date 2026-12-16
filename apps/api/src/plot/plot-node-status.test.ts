import { describe, expect, it } from 'vitest';
import {
  deriveNodeStatus,
  effectiveNodeStatus,
  toManualNodeStatus,
  toPlotNodeStatus
} from './plot-node-status';

// W17 T06 落笔状态推导（剧情强化设计 §4.2）：纯函数口径
describe('plot node status derivation', () => {
  it('无 active 锚点即未落笔；仅有失效锚点也回到未落笔', () => {
    expect(deriveNodeStatus({ active: 0, invalid: 0 })).toBe('unwritten');
    expect(deriveNodeStatus({ active: 0, invalid: 3 })).toBe('unwritten');
  });

  it('有 active 锚点即已落笔；存在失效锚点时在写', () => {
    expect(deriveNodeStatus({ active: 1, invalid: 0 })).toBe('written');
    expect(deriveNodeStatus({ active: 2, invalid: 1 })).toBe('writing');
  });

  it('手改状态优先于推导，清除手改后回到推导', () => {
    expect(effectiveNodeStatus('unwritten', 'finalized')).toEqual({ status: 'finalized', source: 'manual' });
    expect(effectiveNodeStatus('written', null)).toEqual({ status: 'written', source: 'derived' });
    expect(effectiveNodeStatus('writing', 'writing')).toEqual({ status: 'writing', source: 'manual' });
  });

  it('脏数据按未落笔/无手改处理，不抛错', () => {
    expect(toPlotNodeStatus('bogus')).toBe('unwritten');
    expect(toPlotNodeStatus(null)).toBe('unwritten');
    expect(toPlotNodeStatus('written')).toBe('written');
    expect(toManualNodeStatus('bogus')).toBeNull();
    expect(toManualNodeStatus(undefined)).toBeNull();
    expect(toManualNodeStatus('finalized')).toBe('finalized');
  });
});
