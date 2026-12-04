// M-Ed-4 T04：联动类型与选区分类单测。
// 覆盖：classifySelection（人名/段落/设定词）、buildSelectionContext（截断 80 字）。

import { describe, expect, it } from 'vitest';
import { buildSelectionContext, classifySelection, SELECTION_TEXT_LIMIT } from './types';

describe('classifySelection', () => {
  it('2–3 字纯汉字判为人名候选', () => {
    expect(classifySelection('林晚')).toBe('name');
    expect(classifySelection('张三丰')).toBe('name');
    expect(classifySelection('林晚·苏')).toBe('name');
  });

  it('4 字及以上不作人名粗判（多为词组/成语）', () => {
    expect(classifySelection('欧阳娜娜')).toBe('term');
  });

  it('带人称后缀判为人名', () => {
    expect(classifySelection('林晚小姐')).toBe('name');
    expect(classifySelection('王老师')).toBe('name');
  });

  it('含对话特征判为段落', () => {
    expect(classifySelection('他说：「今天月色很好。」')).toBe('paragraph');
    expect(classifySelection('林晚问道：你还好吗？')).toBe('paragraph');
  });

  it('长文本判为段落', () => {
    const long = '这是一段很长的文字内容超过二十个字用于测试段落判定是否准确';
    expect(classifySelection(long)).toBe('paragraph');
  });

  it('带引号判为段落', () => {
    expect(classifySelection('“江湖再见”')).toBe('paragraph');
  });

  it('短文本无特征先判为人名候选（依赖订阅方按角色库精确确认）', () => {
    // 2–3 字纯汉字无其它特征 → name 候选；「灵气」是否人名由角色卡/推荐按数据源确认。
    expect(classifySelection('灵气')).toBe('name');
    expect(classifySelection('炼丹炉')).toBe('name');
  });

  it('含空格或 4 字以上无特征判为设定词', () => {
    expect(classifySelection('灵 气')).toBe('term');
    expect(classifySelection('炼丹炉子')).toBe('term');
  });

  it('空文本判为段落（兜底）', () => {
    expect(classifySelection('')).toBe('paragraph');
    expect(classifySelection('   ')).toBe('paragraph');
  });
});

describe('buildSelectionContext', () => {
  it('截断选区文本到 80 字', () => {
    const text = '字'.repeat(200);
    const ctx = buildSelectionContext(text, 10, 210, 'ch-1');
    expect(ctx.text.length).toBe(SELECTION_TEXT_LIMIT);
    expect(ctx.from).toBe(10);
    expect(ctx.to).toBe(210);
    expect(ctx.chapterId).toBe('ch-1');
  });

  it('短文本不截断并带类型', () => {
    const ctx = buildSelectionContext('林晚', 5, 7, 'ch-2');
    expect(ctx.text).toBe('林晚');
    expect(ctx.type).toBe('name');
  });
});
