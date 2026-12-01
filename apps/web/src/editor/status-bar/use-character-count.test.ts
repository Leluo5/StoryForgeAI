import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { Schema, type Node as PMNode } from 'prosemirror-model';
import {
  useCharacterCount,
  CHAR_DEBOUNCE_MS,
  LARGE_CHAPTER_THRESHOLD,
  extractCountableText,
} from './use-character-count';

// ─────────────────────────── T13 字数 hook 单测 ───────────────────────────
// 覆盖：章节切换立即重算+重置基线、300ms 防抖、超大章增量+空闲校验、
// 今日新增只累计正向增量（会话级）、口径与导出一致。

// 最小 schema：doc + paragraph + text，构造真实 PM Node（有 textBetween/content.size）
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { content: 'text*', group: 'block' },
    text: { group: 'inline' },
  },
});

function makeDoc(text: string): PMNode {
  // 按换行拆成多个段落，模拟真实编辑器文档
  const blocks = text.split('\n').map((line) => ({
    type: 'paragraph',
    content: line ? [{ type: 'text', text: line }] : [],
  }));
  return schema.nodeFromJSON({ type: 'doc', content: blocks });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('extractCountableText（§3.11 口径）', () => {
  it('用换行分隔提取全文', () => {
    const doc = makeDoc('第一段\n第二段');
    // 模拟 textBetween 以 \n 分隔
    const text = doc.textBetween(0, doc.content.size, '\n', '\n');
    expect(text).toBe('第一段\n第二段');
    expect(extractCountableText(doc)).toBe('第一段\n第二段');
  });
});

describe('useCharacterCount（§3.11 字数）', () => {
  it('挂载即显示本章字数（打开章节即显示）', () => {
    const doc = makeDoc('你好世界');
    const { result } = renderHook(() => useCharacterCount(doc, 'ch1'));
    // 初始挂载：chapterId effect 立即重算
    expect(result.current.chars).toBe(4);
  });

  it('输入后 300ms 防抖更新', () => {
    const { result, rerender } = renderHook(
      ({ d }: { d: PMNode }) => useCharacterCount(d, 'ch1'),
      { initialProps: { d: makeDoc('你好') } }
    );
    expect(result.current.chars).toBe(2);
    // 输入新字符
    rerender({ d: makeDoc('你好啊') });
    // 防抖窗口内未更新
    act(() => { vi.advanceTimersByTime(CHAR_DEBOUNCE_MS - 50); });
    expect(result.current.chars).toBe(2);
    // 300ms 后更新
    act(() => { vi.advanceTimersByTime(50); });
    expect(result.current.chars).toBe(3);
  });

  it('切换章节立即重算并重置会话基线', () => {
    const { result, rerender } = renderHook(
      ({ d, id }: { d: PMNode; id: string }) => useCharacterCount(d, id),
      { initialProps: { d: makeDoc('你好世界'), id: 'ch1' } }
    );
    expect(result.current.chars).toBe(4);
    // 切换章节（不同内容）
    rerender({ d: makeDoc('新的章节内容'), id: 'ch2' });
    expect(result.current.chars).toBe(6);
  });

  it('今日新增只累计正向增量（会话级基线）', () => {
    const { result, rerender } = renderHook(
      ({ d }: { d: PMNode }) => useCharacterCount(d, 'ch1'),
      { initialProps: { d: makeDoc('一二三四') } }
    );
    act(() => { vi.advanceTimersByTime(CHAR_DEBOUNCE_MS); });
    // 基线 4；增加 2 → 今日 +2
    rerender({ d: makeDoc('一二三四五六') });
    act(() => { vi.advanceTimersByTime(CHAR_DEBOUNCE_MS); });
    expect(result.current.todayChars).toBe(2);
    // 删除（负增量）→ 今日不减少（只累计正向）
    rerender({ d: makeDoc('一二三') });
    act(() => { vi.advanceTimersByTime(CHAR_DEBOUNCE_MS); });
    expect(result.current.todayChars).toBe(2);
  });
});

describe('useCharacterCount 超大章（§3.11 ≥2万字）', () => {
  it('超大章走增量计算，不防抖', () => {
    const big = '字'.repeat(LARGE_CHAPTER_THRESHOLD + 1);
    const { result, rerender } = renderHook(
      ({ d }: { d: PMNode }) => useCharacterCount(d, 'ch1'),
      { initialProps: { d: makeDoc(big) } }
    );
    expect(result.current.chars).toBe(LARGE_CHAPTER_THRESHOLD + 1);
    // 超大章：立即更新（无 300ms 防抖）
    rerender({ d: makeDoc(big + '新增') });
    expect(result.current.chars).toBe(LARGE_CHAPTER_THRESHOLD + 3);
  });

  it('超大章空闲时段全量校验纠正漂移', () => {
    const big = '字'.repeat(LARGE_CHAPTER_THRESHOLD + 1);
    const { result, rerender } = renderHook(
      ({ d }: { d: PMNode }) => useCharacterCount(d, 'ch1'),
      { initialProps: { d: makeDoc(big) } }
    );
    rerender({ d: makeDoc(big + '两字') });
    expect(result.current.chars).toBe(LARGE_CHAPTER_THRESHOLD + 3);
    // 空闲 5s 后全量校验
    act(() => { vi.advanceTimersByTime(5000); });
    expect(result.current.chars).toBe(LARGE_CHAPTER_THRESHOLD + 3);
  });
});
