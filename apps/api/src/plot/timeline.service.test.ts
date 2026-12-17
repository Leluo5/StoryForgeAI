import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DataSource } from 'typeorm';
import { NotFoundException } from '@nestjs/common';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { TimelineService } from './timeline.service';
import { ChapterEntity } from '../database/chapter.entity';
import { VolumeEntity } from '../database/volume.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { PlotForeshadowEntity } from '../database/plot-foreshadow.entity';
import { PlotForeshadowEventEntity } from '../database/plot-foreshadow-event.entity';
import { CharacterEntity } from '../database/character.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';

// W25a F2 §2.9 时间线服务单测（真实 PostgreSQL）。
// 覆盖：章序排序、节点同章多锚点去重、类型过滤、id 优先于 position 的区间、
// 未定位节点进 undated、伏笔事件按章落位、跨作品 404。
describe('TimelineService', () => {
  let fixture: WritingFixture;
  let service: TimelineService;
  let dataSource: DataSource;
  let chapters: ChapterEntity[];
  let treeId: string;

  beforeEach(async () => {
    fixture = await createWritingFixture();
    dataSource = fixture.dataSource;
    service = new TimelineService(dataSource);
    chapters = await addChapters(3);
    const treeRepo = dataSource.getRepository(PlotTreeEntity);
    treeId = (
      await treeRepo.save(
        treeRepo.create({ id: crypto.randomUUID(), work_id: fixture.workId, title: '主线', source: 'manual' })
      )
    ).id;
  });

  afterEach(async () => {
    await destroyWritingFixture(fixture);
  });

  function at<T>(array: T[], index: number): T {
    const item = array[index];
    if (item === undefined) throw new Error(`数组索引越界：${index}`);
    return item;
  }

  async function addChapters(count: number): Promise<ChapterEntity[]> {
    const volumeRepo = dataSource.getRepository(VolumeEntity);
    const chapterRepo = dataSource.getRepository(ChapterEntity);
    const volume = await volumeRepo.save(
      volumeRepo.create({ id: crypto.randomUUID(), work_id: fixture.workId, title: '时间线卷', position: 2 })
    );
    const list: ChapterEntity[] = [];
    for (let i = 0; i < count; i += 1) {
      list.push(
        await chapterRepo.save(
          chapterRepo.create({
            id: crypto.randomUUID(),
            work_id: fixture.workId,
            volume_id: volume.id,
            title: `时间线章${i + 1}`,
            position: i,
            document: { type: 'doc', content: [] },
            version: 0,
            content_hash: 'x'
          })
        )
      );
    }
    return list;
  }

  async function addNode(
    title: string,
    siblingOrder: number,
    options: { chapterId?: string; pids?: string[]; timePoint?: string } = {}
  ): Promise<PlotNodeEntity> {
    const nodeRepo = dataSource.getRepository(PlotNodeEntity);
    const node = await nodeRepo.save(
      nodeRepo.create({
        id: crypto.randomUUID(),
        tree_id: treeId,
        parent_id: null,
        branch_id: null,
        sibling_order: siblingOrder,
        title,
        summary: `${title}摘要`,
        content: '',
        attributes: options.timePoint ? { time_point: options.timePoint } : {},
        position_x: 0,
        position_y: siblingOrder * 100,
        origin: 'manual'
      })
    );
    const anchorRepo = dataSource.getRepository(PlotNodeTextAnchorEntity);
    for (const pid of options.pids ?? []) {
      await anchorRepo.save(
        anchorRepo.create({
          id: crypto.randomUUID(),
          work_id: fixture.workId,
          tree_id: treeId,
          node_id: node.id,
          chapter_id: options.chapterId ?? at(chapters, 0).id,
          paragraph_pid: pid,
          excerpt: '',
          status: 'active',
          source: 'manual',
          created_by: fixture.authorId
        })
      );
    }
    return node;
  }

  it('章节与节点按章序展开；同节点同章多锚点只出一条并取最早 pid', async () => {
    const node = await addNode('夜访', 2, {
      chapterId: at(chapters, 1).id,
      pids: ['p-9', 'p-2']
    });
    await addNode('未定位', 3, { pids: [] });
    const response = await service.get(fixture.workId, fixture.authorId, {});
    expect(response.chapters).toHaveLength(4);
    const nodeItems = response.items.filter((item) => item.kind === 'node');
    expect(nodeItems).toHaveLength(1);
    expect(nodeItems[0]?.id).toBe(node.id);
    expect(nodeItems[0]?.jump.paragraph_pid).toBe('p-2');
    expect(nodeItems[0]?.position).toBe(2);
    expect(response.undated.map((item) => item.title)).toEqual(['未定位']);
    expect(response.undated_total).toBe(1);
  });

  it('类型过滤只返回指定来源；章节条目固定在最前', async () => {
    await addNode('夜访', 1, { chapterId: at(chapters, 0).id, pids: ['p-1'], timePoint: '第三日' });
    const onlyNodes = await service.get(fixture.workId, fixture.authorId, { kinds: 'node' });
    expect(onlyNodes.items.every((item) => item.kind === 'node')).toBe(true);
    expect(onlyNodes.items[0]?.time_point).toBe('第三日');

    const all = await service.get(fixture.workId, fixture.authorId, {});
    expect(all.items[0]?.kind).toBe('chapter');
    expect(all.items[0]?.position).toBe(0);
  });

  it('区间 id 优先于 position；id 无法解析时回退 position', async () => {
    await addNode('第一章节点', 1, { chapterId: at(chapters, 0).id, pids: ['p-1'] });
    await addNode('第三章节点', 2, { chapterId: at(chapters, 2).id, pids: ['p-3'] });
    const byId = await service.get(fixture.workId, fixture.authorId, {
      fromChapter: at(chapters, 2).id,
      fromPosition: 0
    });
    expect(byId.range.from).toBe(3);
    expect(byId.items.filter((item) => item.kind === 'node').map((item) => item.title)).toEqual(['第三章节点']);

    const fallback = await service.get(fixture.workId, fixture.authorId, {
      fromChapter: crypto.randomUUID(),
      fromPosition: 1
    });
    expect(fallback.range.from).toBe(1);
    expect(fallback.items.filter((item) => item.kind === 'node')).toHaveLength(2);
  });

  it('关系与伏笔事件按章节落位；关系区间读 valid_from_chapter_id', async () => {
    const characterRepo = dataSource.getRepository(CharacterEntity);
    const source = await characterRepo.save(
      characterRepo.create({
        id: crypto.randomUUID(),
        work_id: fixture.workId,
        name: '林远',
        name_key: '林远',
        attributes: []
      })
    );
    const target = await characterRepo.save(
      characterRepo.create({
        id: crypto.randomUUID(),
        work_id: fixture.workId,
        name: '贺兰策',
        name_key: '贺兰策',
        attributes: []
      })
    );
    const typeRows = (await dataSource.query('SELECT id FROM character_relation_types LIMIT 1')) as Array<{ id: string }>;
    const relationRepo = dataSource.getRepository(CharacterRelationEntity);
    await relationRepo.save(
      relationRepo.create({
        id: crypto.randomUUID(),
        work_id: fixture.workId,
        source_id: source.id,
        target_id: target.id,
        type_id: at(typeRows, 0).id,
        directed: true,
        pair_key: [source.id, target.id].sort().join(':'),
        label: '盟友',
        reverse_label: null,
        color: '#336699',
        line_style: 'solid',
        tag: '盟友',
        origin: 'manual',
        valid_from_chapter_id: at(chapters, 1).id,
        valid_from_position: 2
      })
    );

    const foreshadowRepo = dataSource.getRepository(PlotForeshadowEntity);
    const foreshadow = await foreshadowRepo.save(
      foreshadowRepo.create({
        id: crypto.randomUUID(),
        work_id: fixture.workId,
        node_id: null,
        title: '断剑',
        summary: '',
        importance: 'P1',
        status: 'planted',
        expected_payoff_chapter_id: null,
        created_by: fixture.authorId,
        version: 1
      })
    );
    const eventRepo = dataSource.getRepository(PlotForeshadowEventEntity);
    await eventRepo.save(
      eventRepo.create({
        id: crypto.randomUUID(),
        work_id: fixture.workId,
        foreshadow_id: foreshadow.id,
        kind: 'planted',
        chapter_id: at(chapters, 2).id,
        chapter_title_snapshot: '时间线章3',
        paragraph_pid: null,
        note: '',
        created_by: fixture.authorId
      })
    );

    const response = await service.get(fixture.workId, fixture.authorId, { kinds: 'relation,foreshadow' });
    const relationItem = response.items.find((item) => item.kind === 'relation');
    expect(relationItem?.position).toBe(2);
    expect(relationItem?.actors).toEqual(['林远', '贺兰策']);
    const foreshadowItem = response.items.find((item) => item.kind === 'foreshadow');
    expect(foreshadowItem?.position).toBe(3);
    expect(foreshadowItem?.summary).toContain('埋设');
  });

  it('跨作品 404', async () => {
    await expect(service.get(fixture.workId, fixture.otherAuthorId, {})).rejects.toBeInstanceOf(NotFoundException);
  });
});
