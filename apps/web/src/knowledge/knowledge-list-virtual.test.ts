// 知识库管理页 · 固定行高窗口化纯函数（F-04 / T2.1）
// 覆盖：三档密度行高 / 首屏窗口 / 中部滚动 / 到末条 / 空列表 / 关闭态读取。

import { describe, expect, it } from 'vitest';
import {
  KNOWLEDGE_CARD_ROW_HEIGHT,
  KNOWLEDGE_LIST_FALLBACK_VIEWPORT,
  KNOWLEDGE_LIST_OVERSCAN,
  KNOWLEDGE_LIST_VIRTUALIZATION_KEY,
  knowledgeListWindow,
  readKnowledgeListVirtualization
} from './knowledge-list-virtual';

describe('knowledgeListWindow', () => {
  it('按密度提供固定行高（title < compact < comfortable）', () => {
    expect(KNOWLEDGE_CARD_ROW_HEIGHT.title).toBeLessThan(KNOWLEDGE_CARD_ROW_HEIGHT.compact);
    expect(KNOWLEDGE_CARD_ROW_HEIGHT.compact).toBeLessThan(KNOWLEDGE_CARD_ROW_HEIGHT.comfortable);
  });

  it('首屏只渲染可视窗口 ± overscan', () => {
    const result = knowledgeListWindow(500, 0, KNOWLEDGE_LIST_FALLBACK_VIEWPORT, 184);
    expect(result.start).toBe(0);
    expect(result.end).toBe(4 + KNOWLEDGE_LIST_OVERSCAN);
    expect(result.paddingTop).toBe(0);
    expect(result.paddingBottom).toBe((500 - result.end) * 184);
    expect(result.totalHeight).toBe(500 * 184);
  });

  it('中部滚动时窗口跟随偏移', () => {
    const result = knowledgeListWindow(500, 184 * 10, 600, 184);
    expect(result.start).toBe(10 - KNOWLEDGE_LIST_OVERSCAN);
    expect(result.end).toBe(10 + 4 + KNOWLEDGE_LIST_OVERSCAN);
  });

  it('滚动到末条时窗口贴底且不再有底部占位', () => {
    const result = knowledgeListWindow(500, 184 * 500, 600, 184);
    expect(result.end).toBe(500);
    expect(result.paddingBottom).toBe(0);
  });

  it('空列表返回全零窗口', () => {
    expect(knowledgeListWindow(0, 0, 600, 184)).toEqual({
      start: 0, end: 0, paddingTop: 0, paddingBottom: 0, totalHeight: 0
    });
  });
});

describe('readKnowledgeListVirtualization', () => {
  it('默认开启；写入 off 回退整批渲染', () => {
    const storage = (value: string | null) => ({ getItem: () => value });
    expect(readKnowledgeListVirtualization(storage(null))).toBe(true);
    expect(readKnowledgeListVirtualization(storage('on'))).toBe(true);
    expect(readKnowledgeListVirtualization(storage('off'))).toBe(false);
    expect(KNOWLEDGE_LIST_VIRTUALIZATION_KEY).toBe('storyforge.knowledge-list.virtualization');
  });

  it('读取失败时按开启处理（不阻断列表）', () => {
    const storage = { getItem: () => { throw new Error('quota'); } };
    expect(readKnowledgeListVirtualization(storage)).toBe(true);
  });
});
