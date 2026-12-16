import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { ChapterSearchService } from './chapter-search.service';
import { StructureService } from './structure.service';

// M3c-9 T04 正文检索数据库级用例（需真实 PostgreSQL，待 CI 执行）：
// 覆盖标题/正文分组、片段偏移、limit 截断、attrs 假命中剔除、无结果空数组、跨作者 404。
// 本地无 PostgreSQL 时该文件随 api 项目整体不跑（globalSetup 依赖测试库）。
let fixture: WritingFixture;
let service: ChapterSearchService;
let structure: StructureService;

const pid = (n: number): string => `00000000-0000-4000-8000-00000000000${n}`;

function paragraph(text: string, blockPid: string): Record<string, unknown> {
  return { type: 'paragraph', attrs: { pid: blockPid }, content: [{ type: 'text', text }] };
}

async function setDocument(chapterId: string, blocks: Array<Record<string, unknown>>): Promise<void> {
  await fixture.dataSource.query(
    'UPDATE chapters SET document = $2::jsonb WHERE id = $1',
    [chapterId, JSON.stringify({ type: 'doc', content: blocks })]
  );
}

beforeEach(async () => {
  fixture = await createWritingFixture();
  service = new ChapterSearchService(fixture.dataSource);
  structure = new StructureService(fixture.dataSource);
});
afterEach(() => destroyWritingFixture(fixture));

describe('ChapterSearchService（真实 PostgreSQL）', () => {
  it('标题与正文分两组返回，正文命中带片段与偏移', async () => {
    const titleHitId = (await structure.createChapter(fixture.authorId, fixture.workId, fixture.volumeId, {
      title: '雨夜归人'
    })).id;
    await setDocument(fixture.chapterId, [paragraph('推门走进雨夜，灯影摇晃。', pid(1))]);
    const bothId = (await structure.createChapter(fixture.authorId, fixture.workId, fixture.volumeId, {
      title: '雨夜之二'
    })).id;
    await setDocument(bothId, [paragraph('雨落在瓦上。', pid(2))]);

    const result = await service.search(fixture.authorId, fixture.workId, { q: '雨夜' });

    expect(result.query).toBe('雨夜');
    // 标题命中：两章标题都含「雨夜」
    expect(result.titles.map((hit) => hit.id)).toEqual([titleHitId, bothId]);
    // 正文命中：仅第一章正文含「雨夜」；bothId 正文只有「雨」，属标题命中而非正文命中
    expect(result.body.map((hit) => hit.id)).toEqual([fixture.chapterId]);
    const first = result.body[0]!;
    expect(first.offset).toBe(4);
    expect(first.snippet).toContain('雨夜');
    expect(first.title).toBeTruthy();
  });

  it('limit 截断每组结果，缺省用分组默认值', async () => {
    for (let index = 0; index < 3; index += 1) {
      const chapterId = (await structure.createChapter(fixture.authorId, fixture.workId, fixture.volumeId, {
        title: `章 ${index + 1}`
      })).id;
      await setDocument(chapterId, [paragraph(`第${index + 1}段含关键词长风`, pid(index + 1))]);
    }

    const limited = await service.search(fixture.authorId, fixture.workId, { q: '长风', limit: 2 });
    expect(limited.body).toHaveLength(2);
    const defaulted = await service.search(fixture.authorId, fixture.workId, { q: '长风' });
    expect(defaulted.body).toHaveLength(3);
  });

  it('仅在 attrs 中出现关键词的记录不算正文命中', async () => {
    await setDocument(fixture.chapterId, [{
      type: 'paragraph',
      attrs: { pid: pid(1), note: '关键词只出现在属性里' },
      content: [{ type: 'text', text: '正文不含该词' }]
    }]);

    const result = await service.search(fixture.authorId, fixture.workId, { q: '关键词只出现在属性里' });
    expect(result.body).toEqual([]);
    expect(result.titles).toEqual([]);
  });

  it('无结果时两组为空数组；跨作者 404', async () => {
    const empty = await service.search(fixture.authorId, fixture.workId, { q: '不存在的词' });
    expect(empty.titles).toEqual([]);
    expect(empty.body).toEqual([]);
    await expect(service.search(fixture.otherAuthorId, fixture.workId, { q: '雨夜' }))
      .rejects.toMatchObject({ status: 404 });
  });
});
