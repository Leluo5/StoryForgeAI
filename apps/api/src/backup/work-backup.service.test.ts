import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { ChapterEntity } from '../database/chapter.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { PlotVersionEntity } from '../database/plot-version.entity';
import { WorkBackupEntity } from '../database/work-backup.entity';
import { WorkBackupService } from './work-backup.service';

// W25b F6 §2.13 作品备份与恢复（真实 PostgreSQL + 本地 .sfwork 包）
// 覆盖：包内含章节/节点/锚点/版本且无敏感字段、签名下载、dry-run 计数、
//       恢复到新作品后 id 重映射与锚点可校验、checksum 失败拒绝、越权 404、保留 3 份。

let fixture: WritingFixture;
let service: WorkBackupService;
let treeId: string;
let nodeId: string;
let anchorId: string;
let pid: string;

beforeEach(async () => {
  fixture = await createWritingFixture();
  service = new WorkBackupService(fixture.dataSource);
  pid = randomUUID();
  await fixture.dataSource.getRepository(ChapterEntity).update(
    { id: fixture.chapterId },
    {
      document: { type: 'doc', content: [{ type: 'paragraph', attrs: { pid }, content: [{ type: 'text', text: '雨夜' }] }] } as never,
      version: 2
    }
  );
  const trees = fixture.dataSource.getRepository(PlotTreeEntity);
  const tree = await trees.save(
    trees.create({ id: randomUUID(), work_id: fixture.workId, title: '主线', source: 'manual', schema_version: 2, version: 3 })
  );
  treeId = tree.id;
  const nodes = fixture.dataSource.getRepository(PlotNodeEntity);
  const node = await nodes.save(
    nodes.create({
      id: randomUUID(),
      tree_id: tree.id,
      parent_id: null,
      sibling_order: 0,
      title: '夜访',
      summary: null,
      content: '',
      attributes: { time_point: '第三日' },
      position_x: 0,
      position_y: 0,
      group_id: null,
      origin: 'manual'
    })
  );
  nodeId = node.id;
  const anchors = fixture.dataSource.getRepository(PlotNodeTextAnchorEntity);
  const anchor = await anchors.save(
    anchors.create({
      id: randomUUID(),
      work_id: fixture.workId,
      tree_id: tree.id,
      node_id: node.id,
      chapter_id: fixture.chapterId,
      paragraph_pid: pid,
      excerpt: '雨夜',
      status: 'active',
      invalid_reason: null,
      source: 'manual',
      created_by: fixture.authorId
    })
  );
  anchorId = anchor.id;
  const versions = fixture.dataSource.getRepository(PlotVersionEntity);
  await versions.save(
    versions.create({
      id: randomUUID(),
      tree_id: tree.id,
      version_no: 4,
      parent_version_no: null,
      restored_from_version_no: null,
      change_type: 'manual',
      note: '快照',
      snapshot: { schema_version: 2, tree: { title: '主线' }, branches: [], nodes: [], links: [], groups: [] },
      diff_summary: {},
      created_by: fixture.authorId
    })
  );
});

afterEach(async () => {
  const rows = await fixture.dataSource.getRepository(WorkBackupEntity).find({ where: { work_id: fixture.workId } });
  for (const row of rows) {
    if (row.file_key) await unlink(row.file_key).catch(() => undefined);
  }
  await fixture.dataSource.getRepository(WorkBackupEntity).delete({ work_id: fixture.workId });
  await destroyWritingFixture(fixture);
});

async function readZip(buffer: Buffer): Promise<JSZip> {
  return JSZip.loadAsync(buffer);
}

describe('WorkBackupService · 备份包', () => {
  it('生成成功：计数含章节/节点/锚点/版本，包内无敏感字段', async () => {
    const backup = await service.create(fixture.authorId, fixture.workId);
    expect(backup.status).toBe('succeeded');
    expect(backup.download_ready).toBe(true);
    expect(backup.size_bytes).toBeGreaterThan(0);
    expect(backup.checksum).toMatch(/^[a-f0-9]{64}$/);
    expect(backup.counts).toMatchObject({ chapters: 1, nodes: 1, anchors: 1, versions: 1 });

    const download = await service.download(fixture.authorId, fixture.workId, backup.id);
    expect(download.url).toContain(`/works/${fixture.workId}/backups/${backup.id}/file?expires=`);
    const params = new URL(download.url, 'http://localhost').searchParams;
    const file = await service.readFile(
      fixture.workId,
      backup.id,
      Number(params.get('expires')),
      params.get('signature') ?? ''
    );
    expect(file.fileName).toMatch(/\.sfwork$/);

    const zip = await readZip(file.buffer);
    expect(zip.file('manifest.json')).toBeTruthy();
    expect(zip.file('data/chapters.ndjson')).toBeTruthy();
    expect(zip.file('data/plot-anchors.ndjson')).toBeTruthy();
    expect(zip.file('data/plot-versions.ndjson')).toBeTruthy();
    const manifest = JSON.parse(await zip.file('manifest.json')!.async('string'));
    expect(manifest.kind).toBe('work-backup');
    expect(manifest.counts.anchors).toBe(1);
    const workJson = await zip.file('data/work.json')!.async('string');
    expect(workJson).not.toContain('pat_token');
    expect(workJson).not.toContain('system_prompt');
    const anchorsNdjson = await zip.file('data/plot-anchors.ndjson')!.async('string');
    expect(anchorsNdjson).toContain(pid);
  });

  it('保留最近 3 份，签名过期或越权拒绝', async () => {
    for (let index = 0; index < 4; index += 1) {
      const backup = await service.create(fixture.authorId, fixture.workId);
      expect(backup.status).toBe('succeeded');
    }
    const list = await service.list(fixture.authorId, fixture.workId);
    expect(list).toHaveLength(3);

    const [latest] = list;
    await expect(
      service.readFile(fixture.workId, latest!.id, Math.floor(Date.now() / 1000) - 1, 'bad')
    ).rejects.toBeTruthy();
    await expect(service.list(fixture.otherAuthorId, fixture.workId)).rejects.toBeInstanceOf(NotFoundException);
  }, 60_000);
});

describe('WorkBackupService · 恢复', () => {
  it('dry-run 只报告计数；确认后恢复到新作品并保持锚点可校验', async () => {
    const backup = await service.create(fixture.authorId, fixture.workId);
    const dryRun = await service.restore(fixture.authorId, fixture.workId, backup.id, undefined, true);
    expect(dryRun.dry_run).toBe(true);
    expect(dryRun.restored_work_id).toBeNull();
    expect(dryRun.counts).toMatchObject({ chapters: 1, nodes: 1, anchors: 1, versions: 1 });

    const restored = await service.restore(fixture.authorId, fixture.workId, backup.id, undefined, false);
    expect(restored.dry_run).toBe(false);
    expect(restored.restored_work_id).toBeTruthy();
    const newWorkId = restored.restored_work_id!;

    const chapters = await fixture.dataSource.getRepository(ChapterEntity).find({ where: { work_id: newWorkId } });
    expect(chapters).toHaveLength(1);
    const restoredDoc = chapters[0]!.document as { content: Array<{ attrs?: { pid?: string } }> };
    expect(restoredDoc.content[0]?.attrs?.pid).toBe(pid);

    const anchors = await fixture.dataSource.getRepository(PlotNodeTextAnchorEntity).find({ where: { work_id: newWorkId } });
    expect(anchors).toHaveLength(1);
    expect(anchors[0]).toMatchObject({ paragraph_pid: pid, status: 'active' });
    expect(anchors[0]!.id).not.toBe(anchorId);
    expect(anchors[0]!.chapter_id).toBe(chapters[0]!.id);
    expect(anchors[0]!.node_id).not.toBe(nodeId);

    const versions = await fixture.dataSource.getRepository(PlotVersionEntity).find({ where: { tree_id: anchors[0]!.tree_id } });
    expect(versions).toHaveLength(1);
    expect(treeId).not.toBe(anchors[0]!.tree_id);
  }, 60_000);

  it('目标作品已存在时冲突；checksum 不匹配拒绝恢复', async () => {
    const backup = await service.create(fixture.authorId, fixture.workId);
    const conflict = await service.restore(fixture.authorId, fixture.workId, backup.id, fixture.workId, false);
    expect(conflict.restored_work_id).toBeNull();
    expect(conflict.conflicts[0]?.kind).toBe('target_exists');

    const repository = fixture.dataSource.getRepository(WorkBackupEntity);
    await repository.update({ id: backup.id }, { checksum: '0'.repeat(64) });
    await expect(service.restore(fixture.authorId, fixture.workId, backup.id, undefined, false)).rejects.toBeInstanceOf(
      UnprocessableEntityException
    );
  }, 60_000);

  it('恢复写入失败时整体回滚（保护性：包被截断）', async () => {
    const backup = await service.create(fixture.authorId, fixture.workId);
    const repository = fixture.dataSource.getRepository(WorkBackupEntity);
    const row = await repository.findOneByOrFail({ id: backup.id });
    // 人为破坏包内容但保持 checksum（模拟截断造成的 manifest 缺失）
    await mkdir(dirname(row.file_key!), { recursive: true });
    await writeFile(row.file_key!, Buffer.from('not-a-zip'));
    await repository.update({ id: backup.id }, { checksum: createHash('sha256').update(Buffer.from('not-a-zip')).digest('hex') });
    await expect(service.restore(fixture.authorId, fixture.workId, backup.id, undefined, false)).rejects.toBeTruthy();
    const works = await fixture.dataSource.query('SELECT count(*)::int AS count FROM works');
    expect(works[0].count).toBe(1);
  }, 60_000);
});
