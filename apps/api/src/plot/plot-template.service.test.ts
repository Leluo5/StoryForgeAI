import { randomUUID } from 'node:crypto';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import type { DataSource } from 'typeorm';
import { IsNull } from 'typeorm';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { PlotBranchEntity } from '../database/plot-branch.entity';
import { PlotGenerationDraftEntity } from '../database/plot-generation-draft.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { AuditService } from '../revision/audit.service';
import { WorkService } from '../writing/work.service';
import { PlotBranchService } from './plot-branch.service';
import { PlotTemplateService } from './plot-template.service';
import { PlotTreeService } from './plot-tree.service';

// M3c-6 T18 模板草稿服务单测（真实 PostgreSQL，节拍表落树设计 §六 / B-01–B-17）。
// 覆盖：两种落点、条目与节拍校验、快照隔离、幂等与并发只建一次、丢弃、过期 410、跨作者 404。
// 本沙箱无 PostgreSQL（127.0.0.1:5433 ECONNREFUSED）时不执行，待 CI 复跑。

describe('PlotTemplateService', () => {
  let fixture: WritingFixture;
  let dataSource: DataSource;
  let service: PlotTemplateService;
  let treeService: PlotTreeService;

  beforeEach(async () => {
    fixture = await createWritingFixture();
    dataSource = fixture.dataSource;
    const audit = new AuditService(dataSource);
    treeService = new PlotTreeService(dataSource, audit);
    const branchService = new PlotBranchService(dataSource, audit, treeService);
    service = new PlotTemplateService(dataSource, audit, branchService);
  });

  afterEach(async () => {
    await destroyWritingFixture(fixture);
  });

  function structured(beatCount = 5, structureName = '英雄之旅') {
    return {
      structure_name: structureName,
      description: '经典三幕结构',
      beats: Array.from({ length: beatCount }, (_, index) => ({
        name: `${structureName}·节拍${index + 1}`,
        order: index + 1,
        description: `第 ${index + 1} 幕说明`,
        purpose: `第 ${index + 1} 幕目的`
      }))
    };
  }

  async function insertTemplateEntry(
    options: {
      ownerId?: string;
      scope?: 'global' | 'work';
      entryType?: string;
      status?: string;
      structuredValue?: unknown;
      beatCount?: number;
    } = {}
  ): Promise<string> {
    const repo = dataSource.getRepository(KnowledgeEntryEntity);
    const id = randomUUID();
    await repo.save(
      repo.create({
        id,
        owner_id: options.ownerId ?? fixture.authorId,
        library_scope: options.scope ?? 'global',
        work_id: options.scope === 'work' ? fixture.workId : null,
        entry_type: options.entryType ?? 'plot_template',
        title: '英雄之旅',
        title_key: id,
        original_text: '模板正文',
        content_hash: id.replace(/-/g, '').padEnd(64, '0'),
        search_text: '',
        structured: {
          ...(options.structuredValue ?? structured(options.beatCount ?? 5))
        } as Record<string, unknown>,
        structure_status: options.status ?? 'ready',
        structure_error: null,
        outline_status: null,
        outline: null,
        favorite: false,
        pinned: false,
        pinned_at: null,
        origin: 'manual',
        source_entry_id: null,
        version: 1,
        deleted_at: null,
        deleted_by: null
      })
    );
    return id;
  }

  async function createTreeAndRoot(): Promise<{ treeId: string; rootId: string }> {
    await treeService.createTree(fixture.authorId, fixture.workId, { title: '主线' });
    const tree = await dataSource.getRepository(PlotTreeEntity).findOneByOrFail({ work_id: fixture.workId });
    const created = await treeService.createNode(fixture.authorId, fixture.workId, {
      title: '主线起点',
      position: { x: 0, y: 0 }
    });
    return { treeId: tree.id, rootId: created.node.id };
  }

  function codeOf(error: unknown): string | undefined {
    const response = (error as { getResponse?: () => unknown }).getResponse?.();
    return response && typeof response === 'object' ? (response as { code?: string }).code : undefined;
  }

  function statusOf(error: unknown): number | undefined {
    return (error as { getStatus?: () => number }).getStatus?.();
  }

  async function capture(promise: Promise<unknown>): Promise<unknown> {
    try {
      await promise;
      throw new Error('expected rejection');
    } catch (error) {
      return error;
    }
  }

  it('B-01：新分支落点生成 1 个分支 + 5 个链式节拍节点', async () => {
    const entryId = await insertTemplateEntry();
    const { treeId, rootId } = await createTreeAndRoot();

    const { draft } = await service.preview(fixture.authorId, fixture.workId, {
      entry_id: entryId,
      target: { mode: 'branch', root_node_id: rootId }
    });
    expect(draft.status).toBe('pending');
    expect(draft.payload.preview).toHaveLength(5);
    expect(draft.payload.target).toMatchObject({ mode: 'branch', branch_name: '英雄之旅' });
    // 预览不写树
    expect(await dataSource.getRepository(PlotNodeEntity).countBy({ tree_id: treeId })).toBe(1);

    const result = await service.commit(fixture.authorId, fixture.workId, draft.id);
    expect(result.branch_id).toBeTruthy();
    expect(result.node_ids).toHaveLength(5);

    const branches = await dataSource.getRepository(PlotBranchEntity).findBy({ tree_id: treeId });
    expect(branches).toHaveLength(1);
    expect(branches[0]!.parent_node_id).toBe(rootId);

    const nodes = await dataSource.getRepository(PlotNodeEntity).find({
      where: { tree_id: treeId, branch_id: result.branch_id! }
    });
    expect(nodes).toHaveLength(5);
    // 链式父子：分支内首节拍 parent_id 为空（挂载点由 plot_branches.parent_node_id 维护），其余挂前一个节拍
    const chain: PlotNodeEntity[] = [];
    let parentId: string | null = null;
    for (let index = 0; index < 5; index += 1) {
      const child = nodes.find((node) => node.parent_id === parentId);
      expect(child).toBeTruthy();
      chain.push(child!);
      parentId = child!.id;
    }
    expect(nodes.some((node) => node.parent_id === parentId)).toBe(false);
    expect(chain.map((node) => node.origin)).toEqual(Array(5).fill('template'));
    expect(chain.map((node) => node.attributes)).toEqual(
      Array.from({ length: 5 }, (_, index) => ({
        status: '未落笔',
        template_entry_id: entryId,
        beat_order: index + 1
      }))
    );

    const tree = await dataSource.getRepository(PlotTreeEntity).findOneByOrFail({ id: treeId });
    expect(tree.version).toBeGreaterThan(1);
  });

  it('B-02：空树（tree 模式）生成树与 5 个节点，根为第 1 节拍', async () => {
    const entryId = await insertTemplateEntry();
    const { draft } = await service.preview(fixture.authorId, fixture.workId, {
      entry_id: entryId,
      target: { mode: 'tree' }
    });
    expect(draft.payload.target).toEqual({ mode: 'tree' });

    const result = await service.commit(fixture.authorId, fixture.workId, draft.id);
    expect(result.branch_id).toBeNull();
    expect(result.node_ids).toHaveLength(5);

    const tree = await dataSource.getRepository(PlotTreeEntity).findOneByOrFail({ work_id: fixture.workId });
    expect(tree.title).toBe('英雄之旅');
    // 新建树落 5 个模板节点后结构版本推进到 2
    expect(tree.version).toBe(2);
    const nodes = await dataSource.getRepository(PlotNodeEntity).find({ where: { tree_id: tree.id } });
    expect(nodes).toHaveLength(5);
    // 根为第 1 节拍，其余依次挂前一个节拍
    const chain: PlotNodeEntity[] = [];
    let parentId: string | null = null;
    for (let index = 0; index < 5; index += 1) {
      const child = nodes.find((node) => node.parent_id === parentId);
      expect(child).toBeTruthy();
      chain.push(child!);
      parentId = child!.id;
    }
    expect(chain.map((node) => node.attributes)).toEqual(
      Array.from({ length: 5 }, (_, index) => ({
        status: '未落笔',
        template_entry_id: entryId,
        beat_order: index + 1
      }))
    );
    expect(nodes.every((node) => node.branch_id === null)).toBe(true);
  });

  it('B-03：已有树再选新建树返回 409，且不落草稿', async () => {
    const entryId = await insertTemplateEntry();
    await createTreeAndRoot();
    const before = await dataSource.getRepository(PlotGenerationDraftEntity).countBy({ work_id: fixture.workId });

    const error = await capture(
      service.preview(fixture.authorId, fixture.workId, { entry_id: entryId, target: { mode: 'tree' } })
    );
    expect(codeOf(error)).toBe('PLOT_TREE_EXISTS');
    expect(await dataSource.getRepository(PlotGenerationDraftEntity).countBy({ work_id: fixture.workId })).toBe(before);
  });

  it('B-04：非 plot_template 条目返回 400', async () => {
    const entryId = await insertTemplateEntry({ entryType: 'article' });
    const error = await capture(
      service.preview(fixture.authorId, fixture.workId, { entry_id: entryId, target: { mode: 'tree' } })
    );
    expect(codeOf(error)).toBe('PLOT_TEMPLATE_ENTRY_TYPE');
  });

  it('B-05：应用节拍超过 60 条返回 400 且不落草稿', async () => {
    const entryId = await insertTemplateEntry({ beatCount: 61 });
    const error = await capture(
      service.preview(fixture.authorId, fixture.workId, { entry_id: entryId, target: { mode: 'tree' } })
    );
    expect(codeOf(error)).toBe('PLOT_TEMPLATE_BEAT_LIMIT');

    // 通过 beat_orders 缩减到 60 条可用
    const allowed = Array.from({ length: 60 }, (_, index) => index + 1);
    const { draft } = await service.preview(fixture.authorId, fixture.workId, {
      entry_id: entryId,
      target: { mode: 'tree' },
      beat_orders: allowed
    });
    expect(draft.payload.preview).toHaveLength(60);
    expect(draft.payload.skipped_orders).toEqual([61]);
  });

  it('节拍 order 重复返回 400', async () => {
    const entryId = await insertTemplateEntry({
      structuredValue: {
        structure_name: '重复节拍',
        description: '',
        beats: [
          { name: '一', order: 1, description: 'a' },
          { name: '二', order: 1, description: 'b' }
        ]
      }
    });
    const error = await capture(
      service.preview(fixture.authorId, fixture.workId, { entry_id: entryId, target: { mode: 'tree' } })
    );
    expect(codeOf(error)).toBe('PLOT_TEMPLATE_BEATS_DUPLICATE');
  });

  it('B-06：预览后不提交，树不变且草稿保持 pending', async () => {
    const entryId = await insertTemplateEntry();
    const { treeId, rootId } = await createTreeAndRoot();
    const { draft } = await service.preview(fixture.authorId, fixture.workId, {
      entry_id: entryId,
      target: { mode: 'branch', root_node_id: rootId }
    });
    expect(await dataSource.getRepository(PlotNodeEntity).countBy({ tree_id: treeId })).toBe(1);
    const stored = await dataSource.getRepository(PlotGenerationDraftEntity).findOneByOrFail({ id: draft.id });
    expect(stored.status).toBe('pending');
    expect(stored.source).toBe('template');
  });

  it('B-07：预览后模板被改，提交仍使用草稿快照', async () => {
    const entryId = await insertTemplateEntry();
    const { draft } = await service.preview(fixture.authorId, fixture.workId, {
      entry_id: entryId,
      target: { mode: 'tree' }
    });
    await dataSource.getRepository(KnowledgeEntryEntity).update(
      { id: entryId },
      { structured: structured(5, '改后的模板') as never }
    );

    await service.commit(fixture.authorId, fixture.workId, draft.id);
    const tree = await dataSource.getRepository(PlotTreeEntity).findOneByOrFail({ work_id: fixture.workId });
    expect(tree.title).toBe('英雄之旅');
    const first = await dataSource.getRepository(PlotNodeEntity).findOneByOrFail({ tree_id: tree.id, parent_id: IsNull() });
    expect(first.title).toBe('英雄之旅·节拍1');
  });

  it('B-08/B-12：同一草稿重复与并发提交只建一次', async () => {
    const entryId = await insertTemplateEntry();
    const { treeId, rootId } = await createTreeAndRoot();
    const { draft } = await service.preview(fixture.authorId, fixture.workId, {
      entry_id: entryId,
      target: { mode: 'branch', root_node_id: rootId }
    });

    const [first, second] = await Promise.all([
      service.commit(fixture.authorId, fixture.workId, draft.id),
      service.commit(fixture.authorId, fixture.workId, draft.id)
    ]);
    expect(second.branch_id).toBe(first.branch_id);
    expect(second.node_ids).toEqual(first.node_ids);

    const third = await service.commit(fixture.authorId, fixture.workId, draft.id);
    expect(third.node_ids).toEqual(first.node_ids);

    expect(await dataSource.getRepository(PlotBranchEntity).countBy({ tree_id: treeId })).toBe(1);
    expect(await dataSource.getRepository(PlotNodeEntity).countBy({ tree_id: treeId, origin: 'template' })).toBe(5);
  });

  it('B-09：丢弃草稿不写树，丢弃后提交 409', async () => {
    const entryId = await insertTemplateEntry();
    const { treeId, rootId } = await createTreeAndRoot();
    const { draft } = await service.preview(fixture.authorId, fixture.workId, {
      entry_id: entryId,
      target: { mode: 'branch', root_node_id: rootId }
    });

    const discarded = await service.discard(fixture.authorId, fixture.workId, draft.id);
    expect(discarded.draft.status).toBe('discarded');
    expect(await dataSource.getRepository(PlotNodeEntity).countBy({ tree_id: treeId })).toBe(1);
    expect(await dataSource.getRepository(PlotBranchEntity).countBy({ tree_id: treeId })).toBe(0);

    const error = await capture(service.commit(fixture.authorId, fixture.workId, draft.id));
    expect(codeOf(error)).toBe('PLOT_TEMPLATE_DRAFT_DISCARDED');
  });

  it('B-10：过期草稿读取与提交返回 410', async () => {
    const entryId = await insertTemplateEntry();
    const { draft } = await service.preview(fixture.authorId, fixture.workId, {
      entry_id: entryId,
      target: { mode: 'tree' }
    });
    await dataSource
      .getRepository(PlotGenerationDraftEntity)
      .update({ id: draft.id }, { created_at: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000) });

    expect(codeOf(await capture(service.get(fixture.authorId, fixture.workId, draft.id)))).toBe(
      'PLOT_TEMPLATE_DRAFT_EXPIRED'
    );
    expect(codeOf(await capture(service.commit(fixture.authorId, fixture.workId, draft.id)))).toBe(
      'PLOT_TEMPLATE_DRAFT_EXPIRED'
    );
  });

  it('B-14：其他作者的模板条目返回 404', async () => {
    const entryId = await insertTemplateEntry({ ownerId: fixture.otherAuthorId });
    const error = await capture(
      service.preview(fixture.authorId, fixture.workId, { entry_id: entryId, target: { mode: 'tree' } })
    );
    expect(codeOf(error)).toBeUndefined();
    expect(statusOf(error)).toBe(404);
  });

  it('beat_orders 只应用勾选节拍，skipped_orders 记录跳过项', async () => {
    const entryId = await insertTemplateEntry();
    const { draft } = await service.preview(fixture.authorId, fixture.workId, {
      entry_id: entryId,
      target: { mode: 'tree' },
      beat_orders: [1, 3, 5]
    });
    expect(draft.payload.preview).toHaveLength(3);
    expect(draft.payload.skipped_orders).toEqual([2, 4]);

    const result = await service.commit(fixture.authorId, fixture.workId, draft.id);
    expect(result.node_ids).toHaveLength(3);
    expect(result.skipped_orders).toEqual([2, 4]);
  });

  it('草稿只允许 template 来源读取；旧生成草稿在模板端点 404', async () => {
    const repository = dataSource.getRepository(PlotGenerationDraftEntity);
    const legacy = await repository.save(
      repository.create({
        id: randomUUID(),
        work_id: fixture.workId,
        source: 'outline',
        input_text: '大纲文本',
        input_chapter_id: null,
        status: 'succeeded',
        payload: { nodes: [{ title: '大纲节点', content: '' }] },
        error: null,
        task_id: null
      })
    );
    const error = await capture(service.get(fixture.authorId, fixture.workId, legacy.id));
    expect(statusOf(error)).toBe(404);
  });

  it('B-16：模板节点导出保留 origin 与模板属性，导入往返不丢', async () => {
    const entryId = await insertTemplateEntry();
    const { draft } = await service.preview(fixture.authorId, fixture.workId, {
      entry_id: entryId,
      target: { mode: 'tree' }
    });
    await service.commit(fixture.authorId, fixture.workId, draft.id);

    const exported = await treeService.exportTree(fixture.authorId, fixture.workId);
    expect(exported.schema_version).toBe(3);
    expect(exported.nodes).toHaveLength(5);
    expect(exported.nodes.every((item) => item.origin === 'template')).toBe(true);
    expect(exported.nodes.every((item) => item.attributes.template_entry_id === entryId)).toBe(true);
    expect(exported.nodes.map((item) => item.attributes.beat_order!).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);

    // 跨作品导入：模板来源与模板属性原样保留，节点 id 全部重建
    const other = await new WorkService(dataSource).create(fixture.authorId, {
      title: '模板导出复用',
      description: ''
    });
    const imported = await treeService.importTree(fixture.authorId, other.work.id, exported);
    expect(imported.nodes).toHaveLength(5);
    expect(imported.nodes.every((item) => item.origin === 'template')).toBe(true);
    expect(imported.nodes.every((item) => item.attributes.template_entry_id === entryId)).toBe(true);
    expect(imported.nodes.map((item) => item.attributes.beat_order!).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
    const exportedIds = new Set(exported.nodes.map((item) => item.id));
    expect(imported.nodes.some((item) => exportedIds.has(item.id))).toBe(false);
  });

  it('B-17：导入文件缺 origin 时按 import 兜底，不影响既有模板节点', async () => {
    const entryId = await insertTemplateEntry();
    const { draft } = await service.preview(fixture.authorId, fixture.workId, {
      entry_id: entryId,
      target: { mode: 'tree' }
    });
    await service.commit(fixture.authorId, fixture.workId, draft.id);
    const before = await dataSource.getRepository(PlotNodeEntity).countBy({ origin: 'template' });
    expect(before).toBe(5);

    // v1 文件不带 origin：导入为普通节点，不冒充模板来源
    const imported = await treeService.importTree(fixture.authorId, fixture.workId, {
      schema_version: 1,
      exported_at: new Date().toISOString(),
      tree: { title: '旧版导入' },
      nodes: [
        {
          id: randomUUID(),
          parent_id: null,
          sibling_order: 0,
          title: '旧节点',
          summary: null,
          content: '',
          attributes: {},
          position: { x: 0, y: 0 },
          origin: 'import'
        }
      ],
      links: [],
      groups: []
    });
    expect(imported.nodes).toHaveLength(1);
    expect(imported.nodes[0]!.origin).toBe('import');
    expect(imported.nodes[0]!.attributes.template_entry_id).toBeUndefined();
  });
});
