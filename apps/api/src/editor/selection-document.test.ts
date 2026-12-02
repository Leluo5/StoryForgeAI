import { describe, expect, it } from 'vitest';
import { documentSize, readSelectionFromDocument } from './selection-document';

// 两段正文：每段 nodeSize = 5 + 2 = 7，doc.content.size = 14
const document = {
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: '春天来了。' }] },
    { type: 'paragraph', content: [{ type: 'text', text: '太阳升起。' }] }
  ]
};

describe('readSelectionFromDocument', () => {
  it('按 ProseMirror 位置读取单段选区', () => {
    const result = readSelectionFromDocument(document, 1, 6);
    expect(result.selectionText).toBe('春天来了。');
    expect(result.selectionLength).toBe(5);
    expect(result.windowBefore).toBe('');
    expect(result.windowAfter).toBe('\n太阳升起。');
  });

  it('跨段选区用换行连接，而不是把块边界计入文本', () => {
    const result = readSelectionFromDocument(document, 1, 13);
    expect(result.selectionText).toBe('春天来了。\n太阳升起。');
    expect(result.selectionLength).toBe(11);
  });

  it('选区止于段末时不额外带出分隔换行', () => {
    expect(readSelectionFromDocument(document, 1, 7).selectionText).toBe('春天来了。');
  });

  it('第二段选区从块内文本起点开始', () => {
    const result = readSelectionFromDocument(document, 8, 13);
    expect(result.selectionText).toBe('太阳升起。');
    expect(result.windowBefore).toBe('春天来了。\n');
    expect(result.windowAfter).toBe('');
  });

  it('块边界之间的空选区只包含分隔换行', () => {
    const result = readSelectionFromDocument(document, 6, 8);
    expect(result.selectionText).toBe('\n');
  });

  it('空段落仍占两个位置，不产生文本', () => {
    const withEmpty = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '甲' }] },
        { type: 'paragraph' },
        { type: 'paragraph', content: [{ type: 'text', text: '乙' }] }
      ]
    };
    // 第一段 nodeSize=3，空段=2，第三段 nodeSize=3
    expect(documentSize(withEmpty)).toBe(8);
    expect(readSelectionFromDocument(withEmpty, 1, 2).selectionText).toBe('甲');
    expect(readSelectionFromDocument(withEmpty, 2, 3).selectionText).toBe('');
    expect(readSelectionFromDocument(withEmpty, 3, 4).selectionText).toBe('');
    expect(readSelectionFromDocument(withEmpty, 6, 7).selectionText).toBe('乙');
  });

  it('hard_break 记为换行并占一个位置', () => {
    const withBreak = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '上' },
            { type: 'hard_break' },
            { type: 'text', text: '下' }
          ]
        }
      ]
    };
    expect(documentSize(withBreak)).toBe(5);
    expect(readSelectionFromDocument(withBreak, 1, 4).selectionText).toBe('上\n下');
  });
});
