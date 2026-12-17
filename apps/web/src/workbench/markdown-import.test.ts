import { describe, expect, it } from 'vitest';
import { parseMarkdownImport, summarizeImport } from './markdown-import';

describe('markdown drag import (W19 T08)', () => {
  it('splits volume and chapters by heading level', () => {
    const volumes = parseMarkdownImport(
      '# 第一卷\n## 第一章\n正文一\n## 第二章\n正文二\n# 第二卷\n## 第三章\n正文三',
      '全书.md'
    );
    expect(volumes).toHaveLength(2);
    expect(volumes[0]?.title).toBe('第一卷');
    expect(volumes[0]?.chapters.map((chapter) => chapter.title)).toEqual(['第一章', '第二章']);
    expect(volumes[1]?.chapters[0]?.markdown).toBe('正文三');
    expect(summarizeImport(volumes)).toEqual({ volumeCount: 2, chapterCount: 3, characters: 9 });
  });

  it('treats each level-1 heading as a chapter when there is no level-2 heading', () => {
    const volumes = parseMarkdownImport('# 第一章\n内容一\n# 第二章\n内容二', '大纲.md');
    expect(volumes).toHaveLength(1);
    expect(volumes[0]?.title).toBe('大纲');
    expect(volumes[0]?.chapters.map((chapter) => chapter.title)).toEqual(['第一章', '第二章']);
  });

  it('wraps a heading-less document into one chapter titled from the file name', () => {
    const volumes = parseMarkdownImport('只有正文，没有标题。', '片段.md');
    expect(volumes).toEqual([{ title: '片段', chapters: [{ title: '片段', markdown: '只有正文，没有标题。' }] }]);
  });

  it('returns an empty list for empty input and keeps titled chapters without body', () => {
    expect(parseMarkdownImport('   ')).toEqual([]);
    const volumes = parseMarkdownImport('# 第一卷\n## 有内容\n正文\n## 空章\n');
    expect(volumes[0]?.chapters.map((chapter) => chapter.title)).toEqual(['有内容', '空章']);
    expect(volumes[0]?.chapters[1]?.markdown).toBe('');
  });

  it('normalizes CRLF and caps overlong titles', () => {
    const volumes = parseMarkdownImport('# 第一卷\r\n## ' + 'x'.repeat(260) + '\r\n正文', 'a.md');
    expect(volumes[0]?.chapters[0]?.title).toHaveLength(200);
    expect(volumes[0]?.chapters[0]?.markdown).toBe('正文');
  });
});
