import { describe, expect, it, vi } from 'vitest';
import type { ProseMirrorNode } from '@storyforge/contracts';
import { chapterMarkdownFileName, chapterToMarkdown, downloadTextFile } from './chapter-export';

const DOCUMENT: ProseMirrorNode = {
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text: '第一段' }] },
    { type: 'paragraph', content: [{ type: 'text', text: '第二段' }] }
  ]
};

describe('W22 章节导出', () => {
  it('把章节标题作为一级标题，并序列化正文为 Markdown', () => {
    expect(chapterToMarkdown({ title: '第一章 雨夜', document: DOCUMENT })).toBe(
      '# 第一章 雨夜\n\n第一段\n\n第二段'
    );
  });

  it('空标题时只导出正文，空正文时只导出标题', () => {
    expect(chapterToMarkdown({ title: '   ', document: DOCUMENT })).toBe('第一段\n\n第二段');
    expect(chapterToMarkdown({
      title: '空章',
      document: { type: 'doc', content: [{ type: 'paragraph' }] }
    })).toBe('# 空章');
  });

  it('文件名剔除路径与系统非法字符，空标题回落 chapter.md', () => {
    expect(chapterMarkdownFileName('第一章 / 雨夜:序')).toBe('第一章 _ 雨夜_序.md');
    expect(chapterMarkdownFileName('   ')).toBe('chapter.md');
  });

  it('下载走 Blob + 临时链，完成后释放 object URL', () => {
    const click = vi.fn();
    const createElement = vi.fn(() => ({ href: '', download: '', click }));
    const revokeObjectURL = vi.fn();
    const createObjectURL = vi.fn(() => 'blob:chapter');
    downloadTextFile('章节.md', '# 章节', {
      document: { createElement } as unknown as Document,
      url: { createObjectURL, revokeObjectURL }
    });
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(createElement).toHaveBeenCalledWith('a');
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:chapter');
  });
});
