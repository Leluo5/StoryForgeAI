import { describe, expect, it } from 'vitest';
import { countCharacters, todayDelta } from './count';

describe('countCharacters', () => {
  it('counts CJK characters and Chinese punctuation, excluding whitespace and newlines (§3.11 口径)', () => {
    expect(countCharacters('你好，世界')).toBe(5); // 4 汉字 + 1 逗号
    expect(countCharacters('第一段\n第二段')).toBe(6); // 换行不计
    expect(countCharacters(' 首尾空格 ')).toBe(4);
  });

  it('counts latin characters individually (not by word)', () => {
    expect(countCharacters('hello')).toBe(5);
    expect(countCharacters('hello world')).toBe(10); // 空格不计
  });

  it('excludes tabs, full-width spaces, and zero-width characters', () => {
    expect(countCharacters('a\tb')).toBe(2);
    expect(countCharacters('a\u3000b')).toBe(2); // 全角空格
    expect(countCharacters('a\u200Bb')).toBe(2); // 零宽空格
    expect(countCharacters('\uFEFFa')).toBe(1); // BOM
  });

  it('counts surrogate pairs (emoji) as a single unit', () => {
    expect(countCharacters('a😀b')).toBe(3);
  });

  it('returns 0 for empty and whitespace-only text', () => {
    expect(countCharacters('')).toBe(0);
    expect(countCharacters('   \n\t ')).toBe(0);
  });
});

describe('todayDelta', () => {
  it('only accumulates positive deltas (§3.11 只累计正向增量)', () => {
    expect(todayDelta(100, 180)).toBe(80);
  });

  it('clamps negative deltas to zero', () => {
    expect(todayDelta(100, 80)).toBe(0);
  });

  it('returns 0 when equal to the baseline', () => {
    expect(todayDelta(100, 100)).toBe(0);
  });
});
