import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type {
  ChapterContentMatch,
  ChapterSearchResponse,
  ChapterTitleMatch
} from '@storyforge/contracts';
import { WorkEntity } from '../database/work.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { escapeLikePattern, findParagraphHit, listParagraphs } from './chapter-text';

// W21 T04 树内正文检索（章节导航强化设计 §四）。
// 标题命中走 chapters.title，正文命中走 search_text（保存时维护），各取 limit 条；
// 正文命中再解析命中的段落 pid，前端复用 ?pid= 定位高亮。
@Injectable()
export class ChapterSearchService {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  async search(authorId: string, workId: string, query: string, limit: number): Promise<ChapterSearchResponse> {
    const dataSource = this.dataSource;
    const work = await dataSource.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('Work not found');

    const pattern = `%${escapeLikePattern(query)}%`;
    const [titleRows, contentRows] = await Promise.all([
      dataSource.getRepository(ChapterEntity).createQueryBuilder('chapter')
        .select(['chapter.id', 'chapter.title', 'chapter.volume_id', 'chapter.position'])
        .where('chapter.work_id = :workId', { workId })
        .andWhere("chapter.title ILIKE :pattern ESCAPE '\\'", { pattern })
        .orderBy('chapter.volume_id', 'ASC')
        .addOrderBy('chapter.position', 'ASC')
        .limit(limit + 1)
        .getMany(),
      dataSource.getRepository(ChapterEntity).createQueryBuilder('chapter')
        .select(['chapter.id', 'chapter.title', 'chapter.volume_id', 'chapter.position', 'chapter.document'])
        .where('chapter.work_id = :workId', { workId })
        .andWhere("chapter.search_text ILIKE :pattern ESCAPE '\\'", { pattern })
        .orderBy('chapter.volume_id', 'ASC')
        .addOrderBy('chapter.position', 'ASC')
        .limit(limit + 1)
        .getMany()
    ]);

    const titleMatches: ChapterTitleMatch[] = titleRows
      .slice(0, limit)
      .map((chapter) => ({ chapter_id: chapter.id, title: chapter.title }));

    const contentMatches: ChapterContentMatch[] = [];
    for (const chapter of contentRows) {
      if (contentMatches.length >= limit) break;
      const hit = findParagraphHit(listParagraphs(chapter.document), query);
      // 段落内没命中（跨段/空白差异）时跳过，避免给出错误 pid
      if (!hit || !hit.paragraph_pid) continue;
      contentMatches.push({
        chapter_id: chapter.id,
        title: chapter.title,
        snippet: hit.snippet,
        offset: hit.offset,
        paragraph_pid: hit.paragraph_pid
      });
    }

    return {
      query,
      title_matches: titleMatches,
      content_matches: contentMatches,
      truncated: {
        titles: titleRows.length > limit,
        contents: contentRows.length > limit
      }
    };
  }
}
