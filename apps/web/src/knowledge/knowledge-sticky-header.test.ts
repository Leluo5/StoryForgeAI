import { describe, expect, it } from 'vitest';
import {
  nextKnowledgeStickyHeaderState,
  STICKY_COMPRESS_ENTER,
  STICKY_COMPRESS_EXIT
} from './knowledge-sticky-header';

describe('知识库粘性头状态机（P1-14）', () => {
  it('展开态只在超过进入阈值后压缩', () => {
    expect(nextKnowledgeStickyHeaderState('expanded', 0)).toBe('expanded');
    expect(nextKnowledgeStickyHeaderState('expanded', STICKY_COMPRESS_ENTER)).toBe('expanded');
    expect(nextKnowledgeStickyHeaderState('expanded', STICKY_COMPRESS_ENTER + 1)).toBe('compressed');
  });

  it('压缩态只在低于退出阈值后展开（迟滞区间保持原态）', () => {
    expect(nextKnowledgeStickyHeaderState('compressed', 120)).toBe('compressed');
    expect(nextKnowledgeStickyHeaderState('compressed', STICKY_COMPRESS_ENTER)).toBe('compressed');
    expect(nextKnowledgeStickyHeaderState('compressed', STICKY_COMPRESS_EXIT)).toBe('compressed');
    expect(nextKnowledgeStickyHeaderState('compressed', STICKY_COMPRESS_EXIT - 1)).toBe('expanded');
  });

  it('临界区间内不来回切换，负值/非法值按 0 处理', () => {
    expect(nextKnowledgeStickyHeaderState('expanded', 20)).toBe('expanded');
    expect(nextKnowledgeStickyHeaderState('compressed', 20)).toBe('compressed');
    expect(nextKnowledgeStickyHeaderState('compressed', -10)).toBe('expanded');
    expect(nextKnowledgeStickyHeaderState('expanded', Number.NaN)).toBe('expanded');
  });
});
