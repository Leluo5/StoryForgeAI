import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { countDocumentCharacters } from './work.service';
import {
  assembleChapterNavigation,
  type NavigationChapterRow,
  type NavigationCountRow,
  type NavigationVolumeRow
} from './navigation.service';

// M3c-9 T01 聚合拼装纯函数测试（不连数据库，可在任意环境跑）：
// 覆盖卷汇总 = 章之和、最后编辑取卷内最大值、计数按章分组后汇总、空卷与未知卷兜底。
// 依赖真实 PostgreSQL 的端到端用例见 navigation.service.db.test.ts（待 CI）。

function volumeRow(id: string, overrides: Partial<NavigationVolumeRow> = {}): NavigationVolumeRow {
  return {
    volume_id: id,
    volume_title: '第一卷',
    volume_position: 0,
    volume_word_target: 0,
    ...overrides
  };
}

function chapterRow(volumeId: string, overrides: Partial<NavigationChapterRow> = {}): NavigationChapterRow {
  return {
    id: randomUUID(),
    volume_id: volumeId,
    title: '第一章 雨夜',
    position: 0,
    stage: 'draft',
    word_target: 0,
    updated_at: new Date('2026-12-17T08:00:00.000Z'),
    document: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '雨夜 归人' }] }] },
    ...overrides
  };
}

function countRow(chapterId: string, total: number): NavigationCountRow {
  return { chapter_id: chapterId, total };
}

describe('assembleChapterNavigation', () => {
  it('卷汇总等于卷内章之和，计数按章分组后上卷', () => {
    const volumeId = randomUUID();
    const first = chapterRow(volumeId, { position: 0, word_target: 3000 });
    const second = chapterRow(volumeId, {
      position: 1,
      word_target: 1500,
      document: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '长夜' }] }] }
    });

    const result = assembleChapterNavigation(
      randomUUID(),
      [volumeRow(volumeId, { volume_word_target: 5000 })],
      [first, second],
      [countRow(first.id, 2), countRow(second.id, 1)],
      [countRow(first.id, 3)],
      [countRow(first.id, 1), countRow(second.id, 4)]
    );

    const volume = result.volumes[0];
    expect(volume).toBeDefined();
    expect(volume?.chapters.map((chapter) => chapter.id)).toEqual([first.id, second.id]);
    expect(volume?.wordCount).toBe(volume!.chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0));
    expect(volume?.wordTarget).toBe(5000);
    expect(volume?.pending).toEqual({ revisions: 3, todos: 3, comments: 5 });
    expect(volume?.chapters[1]?.pending).toEqual({ revisions: 1, todos: 0, comments: 4 });
    expect(volume?.stage).toBeNull();
  });

  it('字数与 countDocumentCharacters 同源（4 个非空白汉字）', () => {
    const volumeId = randomUUID();
    const row = chapterRow(volumeId);
    const result = assembleChapterNavigation(randomUUID(), [volumeRow(volumeId)], [row], [], [], []);
    expect(result.volumes[0]?.chapters[0]?.wordCount).toBe(4);
    expect(result.volumes[0]?.chapters[0]?.wordCount).toBe(countDocumentCharacters(row.document));
  });

  it('无计数行时三项计数为 0，目标 0 原样返回', () => {
    const volumeId = randomUUID();
    const result = assembleChapterNavigation(randomUUID(), [volumeRow(volumeId)], [chapterRow(volumeId)], [], [], []);
    expect(result.volumes[0]?.chapters[0]?.pending).toEqual({ revisions: 0, todos: 0, comments: 0 });
    expect(result.volumes[0]?.chapters[0]?.wordTarget).toBe(0);
  });

  it('卷最后编辑取卷内最大值，空卷为 null', () => {
    const filled = randomUUID();
    const empty = randomUUID();
    const older = chapterRow(filled, { updated_at: new Date('2026-12-10T00:00:00.000Z') });
    const newer = chapterRow(filled, { updated_at: new Date('2026-12-16T12:30:00.000Z') });

    const result = assembleChapterNavigation(
      randomUUID(),
      [volumeRow(filled, { volume_position: 0 }), volumeRow(empty, { volume_position: 1 })],
      [older, newer],
      [],
      [],
      []
    );

    expect(result.volumes[0]?.lastEditedAt).toBe('2026-12-16T12:30:00.000Z');
    expect(result.volumes[1]?.wordCount).toBe(0);
    expect(result.volumes[1]?.lastEditedAt).toBeNull();
    expect(result.volumes[1]?.chapters).toEqual([]);
  });

  it('作品无卷时 LEFT JOIN 的 null 卷被过滤，返回空卷列表', () => {
    const result = assembleChapterNavigation(
      randomUUID(),
      [{ volume_id: null, volume_title: null, volume_position: null, volume_word_target: null }],
      [],
      [],
      [],
      []
    );
    expect(result.volumes).toEqual([]);
  });

  it('章节按输入的 position 顺序进入所属卷，未知卷的章节被忽略', () => {
    const first = randomUUID();
    const second = randomUUID();
    const chapterA = chapterRow(first, { position: 0 });
    const chapterB = chapterRow(second, { position: 1 });
    const unknown = chapterRow(randomUUID());

    const result = assembleChapterNavigation(
      randomUUID(),
      [volumeRow(first, { volume_position: 0 }), volumeRow(second, { volume_position: 1 })],
      [chapterB, chapterA, unknown],
      [],
      [],
      []
    );

    expect(result.volumes.map((volume) => volume.id)).toEqual([first, second]);
    expect(result.volumes[0]?.chapters.map((chapter) => chapter.id)).toEqual([chapterA.id]);
    expect(result.volumes[1]?.chapters.map((chapter) => chapter.id)).toEqual([chapterB.id]);
  });
});
