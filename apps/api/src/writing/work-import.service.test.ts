import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { WorkImportService } from './work-import.service';
import { VolumeEntity } from '../database/volume.entity';
import { ChapterEntity } from '../database/chapter.entity';

let fixture: WritingFixture;
let importer: WorkImportService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  importer = new WorkImportService(fixture.dataSource);
});
afterEach(() => destroyWritingFixture(fixture));

const request = {
  dry_run: false,
  volumes: [
    {
      title: '导入卷',
      chapters: [
        { title: '导入第一章', markdown: '# 开场\n\n雨夜，主角遇见线人。' },
        { title: '导入第二章', markdown: '## 转折\n\n线人离开。' }
      ]
    }
  ]
};

describe('WorkImportService (W19 T08, real PostgreSQL)', () => {
  it('computes the preview on dry_run without writing anything', async () => {
    const before = await fixture.dataSource.getRepository(ChapterEntity).count({ where: { work_id: fixture.workId } });
    const result = await importer.import(fixture.authorId, fixture.workId, { ...request, dry_run: true });
    expect(result.dry_run).toBe(true);
    expect(result.preview.volume_count).toBe(1);
    expect(result.preview.chapter_count).toBe(2);
    expect(result.preview.characters).toBeGreaterThan(0);
    expect(result.preview.volumes[0]?.chapters.map((chapter) => chapter.title))
      .toEqual(['导入第一章', '导入第二章']);
    expect(result.created_chapter_ids).toEqual([]);
    const after = await fixture.dataSource.getRepository(ChapterEntity).count({ where: { work_id: fixture.workId } });
    expect(after).toBe(before);
  });

  it('creates volumes after existing ones and chapters in order, with search text and stage defaults', async () => {
    const existingVolumes = await fixture.dataSource.getRepository(VolumeEntity)
      .find({ where: { work_id: fixture.workId }, order: { position: 'ASC' } });
    const result = await importer.import(fixture.authorId, fixture.workId, request);
    expect(result.dry_run).toBe(false);
    expect(result.created_volume_ids).toHaveLength(1);
    expect(result.created_chapter_ids).toHaveLength(2);
    expect(result.created_chapters.map((chapter) => chapter.title)).toEqual(['导入第一章', '导入第二章']);

    const createdVolume = await fixture.dataSource.getRepository(VolumeEntity)
      .findOneByOrFail({ id: result.created_volume_ids[0]! });
    expect(createdVolume.position).toBe(existingVolumes[0]!.position + 1);

    const chapters = await fixture.dataSource.getRepository(ChapterEntity)
      .find({ where: { volume_id: createdVolume.id }, order: { position: 'ASC' } });
    expect(chapters.map((chapter) => [chapter.title, chapter.position])).toEqual([
      ['导入第一章', 0],
      ['导入第二章', 1]
    ]);
    expect(chapters[0]?.stage).toBe('draft');
    expect(chapters[0]?.search_text).toContain('主角遇见线人');
    expect(chapters[0]?.stage_updated_at).not.toBeNull();
  });

  it('rejects foreign authors', async () => {
    await expect(importer.import(fixture.otherAuthorId, fixture.workId, request))
      .rejects.toMatchObject({ status: 404 });
  });
});
