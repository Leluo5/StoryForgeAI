import { describe, expect, it } from 'vitest';
import { escapeLikePattern, findSearchSnippet, flattenDocumentText } from './chapter-search.service';

// M3c-9 T04 纯函数测试（不连数据库）：正文纯文本化、命中偏移与片段、LIKE 通配符转义。
// 真实数据库检索用例见 chapter-search.service.db.test.ts 与 test/chapter-search.e2e-spec.ts（待 CI）。

const pid = (n: number): string => `00000000-0000-4000-8000-00000000000${n}`;

function paragraph(text: string, blockPid: string): Record<string, unknown> {
  return { type: 'paragraph', attrs: { pid: blockPid }, content: [{ type: 'text', text }] };
}

describe('flattenDocumentText', () => {
  it('拼接 text 节点，块级之间单换行，隐藏 attrs 不进纯文本', () => {
    const document = {
      type: 'doc',
      content: [
        paragraph('第一章 雨夜', pid(1)),
        { type: 'heading', attrs: { level: 2, pid: pid(2) }, content: [{ type: 'text', text: '小标题' }] },
        paragraph('推门走进雨夜', pid(3))
      ]
    };
    expect(flattenDocumentText(document)).toBe('第一章 雨夜\n小标题\n推门走进雨夜');
  });

  it('收敛连续空行并去除首尾空白；空文档返回空串', () => {
    const document = {
      type: 'doc',
      content: [paragraph('甲', pid(1)), { type: 'paragraph' }, { type: 'paragraph' }, paragraph('乙', pid(2))]
    };
    expect(flattenDocumentText(document)).toBe('甲\n乙');
    expect(flattenDocumentText({ type: 'doc', content: [] })).toBe('');
    expect(flattenDocumentText(null)).toBe('');
  });
});

describe('findSearchSnippet', () => {
  const text = `${'甲'.repeat(40)}雨夜${'乙'.repeat(40)}`;

  it('返回 0 基偏移与前后文片段，两侧补省略号', () => {
    const hit = findSearchSnippet(text, '雨夜');
    expect(hit?.offset).toBe(40);
    expect(hit?.snippet.startsWith('…')).toBe(true);
    expect(hit?.snippet.endsWith('…')).toBe(true);
    expect(hit?.snippet).toContain('雨夜');
  });

  it('大小写不敏感且保留原文大小写', () => {
    const hit = findSearchSnippet('The Rainy Night', 'rainy');
    expect(hit?.offset).toBe(4);
    expect(hit?.snippet).toContain('Rainy');
  });

  it('未命中或空关键词返回 null', () => {
    expect(findSearchSnippet(text, '不存在的词')).toBeNull();
    expect(findSearchSnippet(text, '')).toBeNull();
  });

  it('命中在开头/结尾时不补多余省略号', () => {
    expect(findSearchSnippet('雨夜归人', '雨夜')?.snippet).toBe('雨夜归人');
    expect(findSearchSnippet('雨夜归人', '归人')?.snippet).toBe('雨夜归人');
  });
});

describe('escapeLikePattern', () => {
  it('转义 % _ \\ 三个通配符，其余原样', () => {
    expect(escapeLikePattern('100%_真实\\路径')).toBe('100\\%\\_真实\\\\路径');
    expect(escapeLikePattern('雨夜')).toBe('雨夜');
  });
});
