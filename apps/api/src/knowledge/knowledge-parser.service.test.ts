// W28 知识库作者上下文：解析分块阈值 / 单块大小按作者生效值（纯单测，不连 DB）
import { describe, expect, it, vi } from 'vitest';
import { KnowledgeParserService } from './knowledge-parser.service';
import { DEFAULT_KNOWLEDGE_CHUNKING } from '../feature-settings/feature-limits';
import type { KnowledgeLlmContext, KnowledgeLlmProvider } from './knowledge-llm.provider';
import type { KnowledgeOutlineService } from './knowledge-outline.service';

function makeParser() {
  const contexts: KnowledgeLlmContext[] = [];
  const llm = {
    detectType: vi.fn(async () => ({ type: 'article' as const })),
    parseArticle: vi.fn(async (context: KnowledgeLlmContext) => {
      contexts.push(context);
      return {
        paragraphs: [context.rawContent],
        key_points: [],
        summary: context.rawContent.slice(0, 10),
        tag_list: []
      };
    }),
    parsePaper: vi.fn(),
    parseNovel: vi.fn(),
    parseInspiration: vi.fn(),
    enrichInspiration: vi.fn()
  } as unknown as KnowledgeLlmProvider;
  const parser = new KnowledgeParserService(llm, {} as unknown as KnowledgeOutlineService);
  return { parser, llm, contexts };
}

const CONTEXT: KnowledgeLlmContext = { rawContent: '0123456789', source: 'test' };

describe('KnowledgeParserService · 分块口径', () => {
  it('无作者上下文 → 默认 6000 / 3000，短文本不分块', async () => {
    const { parser, llm, contexts } = makeParser();
    expect(DEFAULT_KNOWLEDGE_CHUNKING).toEqual({ threshold: 6000, chunkSize: 3000 });

    const structured = await parser.parseArticle(CONTEXT);

    expect(llm.parseArticle).toHaveBeenCalledTimes(1);
    expect(contexts[0]!.rawContent).toBe(CONTEXT.rawContent);
    expect(structured.paragraphs).toEqual([CONTEXT.rawContent]);
  });

  it('作者分块阈值/单块大小生效 → 超过阈值按块切分并逐块解析', async () => {
    const { parser, llm, contexts } = makeParser();

    const structured = await parser.parseArticle(CONTEXT, { threshold: 4, chunkSize: 3 });

    // 10 字按 3 字切分：3 + 3 + 3 + 1
    expect(llm.parseArticle).toHaveBeenCalledTimes(4);
    expect(contexts.map((c) => c.rawContent)).toEqual(['012', '345', '678', '9']);
    expect(structured.paragraphs).toEqual(['012', '345', '678', '9']);
  });

  it('parseEntry 透传作者分块口径（阈值与块大小成对使用）', async () => {
    const { parser, llm, contexts } = makeParser();

    const parsed = await parser.parseEntry(CONTEXT, undefined, { threshold: 4, chunkSize: 5 });

    expect(parsed.type).toBe('article');
    expect(parsed.degraded).toBe(false);
    expect(llm.parseArticle).toHaveBeenCalledTimes(2);
    expect(contexts.map((c) => c.rawContent)).toEqual(['01234', '56789']);
  });

  it('未传分块口径（旧调用方）→ 沿用默认，不报错', async () => {
    const { parser, llm } = makeParser();
    await parser.parseEntry(CONTEXT, 'article');
    expect(llm.parseArticle).toHaveBeenCalledTimes(1);
  });
});
