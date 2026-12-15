import { randomUUID } from 'node:crypto';
import {
  ConflictException,
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException
} from '@nestjs/common';
import { DataSource, QueryFailedError, type EntityManager } from 'typeorm';
import {
  PLOT_TEMPLATE_DRAFT_TTL_DAYS,
  plotTemplateStructuredSchema,
  type PlotTemplateBeatSnapshot,
  type PlotTemplateCommitResponse,
  type PlotTemplateDraft,
  type PlotTemplateDraftPayload,
  type PlotTemplatePreviewRequest
} from '@storyforge/contracts';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { PlotBranchEntity } from '../database/plot-branch.entity';
import { PlotGenerationDraftEntity } from '../database/plot-generation-draft.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from '../revision/audit.service';
import { PlotBranchService } from './plot-branch.service';
import { PlotVersionService } from './plot-version.service';
import { PlotTemplateRuleError, buildTemplatePreview, normalizeTemplateBeats } from './plot-template-preview';
import type { NormalizedTemplateBeats } from './plot-template-preview';

// M3c-6 T18/T19 节拍表落树服务（节拍表落树设计 §6.1–§6.3 / §5.2）：
// - 预览：校验 plot_template 条目、节拍与落点，写 source='template' 草稿（不写树）
// - 提交：行锁串行化；分支或空树 + 节拍链在同一事务；重复提交返回首次结果
// - 丢弃与过期：7 天 TTL，读取与提交过期均 410；预览时顺带清理本作品过期 pending
// - 草稿路径与旧 /generations 严格隔离：本服务只读写 source='template'

export const PLOT_TEMPLATE_DISABLED = 'PLOT_TEMPLATE_DISABLED';
const DRAFT_TTL_MS = PLOT_TEMPLATE_DRAFT_TTL_DAYS * 24 * 60 * 60 * 1000;

function expiresAt(createdAt: Date): Date {
  return new Date(createdAt.getTime() + DRAFT_TTL_MS);
}

function mapDraft(draft: PlotGenerationDraftEntity): PlotTemplateDraft {
  return {
    id: draft.id,
    work_id: draft.work_id,
    source: 'template',
    input_text: draft.input_text,
    status: draft.status as PlotTemplateDraft['status'],
    payload: draft.payload as unknown as PlotTemplateDraftPayload,
    created_at: draft.created_at.toISOString(),
    updated_at: draft.updated_at.toISOString(),
    expires_at: expiresAt(draft.created_at).toISOString()
  };
}

function ruleError(error: unknown): never {
  if (error instanceof PlotTemplateRuleError) {
    throw new UnprocessableEntityException({ code: error.code, message: error.message });
  }
  throw error;
}

@Injectable()
export class PlotTemplateService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PlotBranchService) private readonly branches: PlotBranchService,
    @Optional() @Inject(PlotVersionService) private readonly versions?: PlotVersionService
  ) {}

  private async assertOwnedWork(manager: EntityManager, authorId: string, workId: string): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  private async loadTemplateEntry(
    manager: EntityManager,
    authorId: string,
    workId: string,
    entryId: string
  ): Promise<{ structureName: string; beats: PlotTemplateBeatSnapshot[] }> {
    const entry = await manager
      .getRepository(KnowledgeEntryEntity)
      .createQueryBuilder('entry')
      .where('entry.id = :entryId', { entryId })
      .andWhere('entry.owner_id = :authorId', { authorId })
      .andWhere(
        "(entry.library_scope = 'global' OR (entry.library_scope = 'work' AND entry.work_id = :workId))",
        { workId }
      )
      .getOne();
    // 跨作者 / 跨作品一律 404，不泄露存在性（B-14）
    if (!entry) throw new NotFoundException('模板条目不存在');
    if (entry.entry_type !== 'plot_template') {
      throw new UnprocessableEntityException({ code: 'PLOT_TEMPLATE_ENTRY_TYPE', message: '条目不是情节模板' });
    }
    if (entry.structure_status !== 'ready' || !entry.structured) {
      throw new UnprocessableEntityException({
        code: 'PLOT_TEMPLATE_NOT_READY',
        message: '模板结构化尚未完成'
      });
    }
    const parsed = plotTemplateStructuredSchema.safeParse(entry.structured);
    if (!parsed.success) {
      throw new UnprocessableEntityException({
        code: 'PLOT_TEMPLATE_STRUCTURED_INVALID',
        message: '模板结构化字段不合法'
      });
    }
    return {
      structureName: parsed.data.structure_name,
      beats: parsed.data.beats.map((beat) => ({
        name: beat.name,
        order: beat.order,
        description: beat.description,
        ...(beat.purpose !== undefined ? { purpose: beat.purpose } : {})
      }))
    };
  }

  private async purgeExpiredPending(manager: EntityManager, workId: string): Promise<void> {
    // 只清理 template 来源的 pending 草稿；committed / discarded 保留审计（B-15）
    await manager
      .getRepository(PlotGenerationDraftEntity)
      .createQueryBuilder()
      .delete()
      .where("work_id = :workId AND source = 'template' AND status = 'pending'", { workId })
      .andWhere('created_at < :cutoff', { cutoff: new Date(Date.now() - DRAFT_TTL_MS) })
      .execute();
  }

  async preview(
    authorId: string,
    workId: string,
    input: PlotTemplatePreviewRequest
  ): Promise<{ draft: PlotTemplateDraft }> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      await this.purgeExpiredPending(manager, workId);

      const { structureName, beats } = await this.loadTemplateEntry(manager, authorId, workId, input.entry_id);
      let normalized: NormalizedTemplateBeats;
      try {
        normalized = normalizeTemplateBeats(beats, input.beat_orders);
      } catch (error) {
        ruleError(error);
      }

      const tree = await manager.getRepository(PlotTreeEntity).findOneBy({ work_id: workId });
      let target: PlotTemplateDraftPayload['target'];
      if (input.target.mode === 'tree') {
        if (tree) {
          throw new ConflictException({ code: 'PLOT_TREE_EXISTS', message: '作品已有剧情树，只能选择新分支' });
        }
        target = { mode: 'tree' };
      } else {
        if (!tree) {
          throw new ConflictException({ code: 'PLOT_TREE_MISSING', message: '作品还没有剧情树，请选择新建树' });
        }
        const root = await manager
          .getRepository(PlotNodeEntity)
          .findOneBy({ id: input.target.root_node_id, tree_id: tree.id });
        if (!root) throw new NotFoundException('挂载节点不存在');
        if (root.branch_id) {
          const mountBranch = await manager
            .getRepository(PlotBranchEntity)
            .findOneBy({ id: root.branch_id, tree_id: tree.id });
          if (mountBranch?.parent_branch_id) {
            throw new ConflictException({
              code: 'PLOT_BRANCH_DEPTH_EXCEEDED',
              message: '挂载点位于二级分支内，不能再建子分支'
            });
          }
        }
        target = {
          mode: 'branch',
          root_node_id: root.id,
          branch_name: (input.target.branch_name ?? structureName).slice(0, 120)
        };
      }

      const chain = buildTemplatePreview(normalized.applied);
      const payload: PlotTemplateDraftPayload = {
        template_entry_id: input.entry_id,
        structure_name: structureName.slice(0, 120),
        beats: normalized.beats,
        target,
        skipped_orders: normalized.skipped_orders,
        preview: chain.preview
      };
      const repository = manager.getRepository(PlotGenerationDraftEntity);
      const draft = await repository.save(
        repository.create({
          id: randomUUID(),
          work_id: workId,
          source: 'template',
          input_text: payload.structure_name,
          input_chapter_id: null,
          status: 'pending',
          payload: payload as unknown as Record<string, unknown>,
          error: null,
          task_id: null
        })
      );
      await this.audit.record(
        authorId,
        'plot_template_preview',
        'plot_generation',
        draft.id,
        {
          template_entry_id: input.entry_id,
          target_mode: target.mode,
          beat_count: chain.preview.length,
          skipped_orders: normalized.skipped_orders
        },
        workId,
        manager
      );
      return { draft: mapDraft(draft) };
    });
  }

  private async lockDraft(
    manager: EntityManager,
    workId: string,
    draftId: string
  ): Promise<PlotGenerationDraftEntity> {
    const draft = await manager
      .getRepository(PlotGenerationDraftEntity)
      .createQueryBuilder('draft')
      .setLock('pessimistic_write')
      .where('draft.id = :draftId', { draftId })
      .andWhere('draft.work_id = :workId', { workId })
      .andWhere("draft.source = 'template'")
      .getOne();
    if (!draft) throw new NotFoundException('模板草稿不存在');
    return draft;
  }

  private assertNotExpired(draft: PlotGenerationDraftEntity): void {
    if (expiresAt(draft.created_at).getTime() <= Date.now()) {
      throw new GoneException({ code: 'PLOT_TEMPLATE_DRAFT_EXPIRED', message: '模板草稿已过期，请重新预览' });
    }
  }

  private async createTree(
    manager: EntityManager,
    workId: string,
    title: string
  ): Promise<PlotTreeEntity> {
    const repository = manager.getRepository(PlotTreeEntity);
    try {
      return await repository.save(
        repository.create({
          id: randomUUID(),
          work_id: workId,
          title: title.slice(0, 120) || '主线剧情',
          source: 'manual',
          schema_version: 1,
          version: 1
        })
      );
    } catch (error) {
      if (error instanceof QueryFailedError && (error.driverError as { code?: string })?.code === '23505') {
        throw new ConflictException({ code: 'PLOT_TREE_EXISTS', message: '作品已有剧情树' });
      }
      throw error;
    }
  }

  async get(authorId: string, workId: string, draftId: string): Promise<{ draft: PlotTemplateDraft }> {
    await this.assertOwnedWork(this.dataSource.manager, authorId, workId);
    const draft = await this.dataSource
      .getRepository(PlotGenerationDraftEntity)
      .findOneBy({ id: draftId, work_id: workId, source: 'template' });
    if (!draft) throw new NotFoundException('模板草稿不存在');
    this.assertNotExpired(draft);
    return { draft: mapDraft(draft) };
  }

  async commit(authorId: string, workId: string, draftId: string): Promise<PlotTemplateCommitResponse> {
    const result = await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const draft = await this.lockDraft(manager, workId, draftId);
      const payload = draft.payload as unknown as PlotTemplateDraftPayload;

      // 幂等：已提交直接返回首次结果（B-08 / B-12）
      if (draft.status === 'committed' && payload.committed) {
        return {
          draft_id: draft.id,
          branch_id: payload.committed.branch_id,
          node_ids: payload.committed.node_ids,
          skipped_orders: payload.skipped_orders,
          version: payload.committed.version
        };
      }
      if (draft.status === 'discarded') {
        throw new ConflictException({ code: 'PLOT_TEMPLATE_DRAFT_DISCARDED', message: '草稿已丢弃' });
      }
      if (draft.status !== 'pending') {
        throw new ConflictException({ code: 'PLOT_TEMPLATE_DRAFT_STATE', message: '草稿状态不可提交' });
      }
      this.assertNotExpired(draft);

      let tree: PlotTreeEntity;
      let branchId: string | null = null;
      if (payload.target.mode === 'tree') {
        const existing = await manager.getRepository(PlotTreeEntity).findOneBy({ work_id: workId });
        if (existing) {
          throw new ConflictException({ code: 'PLOT_TREE_EXISTS', message: '作品已有剧情树' });
        }
        tree = await this.createTree(manager, workId, payload.structure_name);
      } else {
        const existing = await manager
          .getRepository(PlotTreeEntity)
          .createQueryBuilder('t')
          .setLock('pessimistic_write')
          .where('t.work_id = :workId', { workId })
          .getOne();
        if (!existing) throw new ConflictException({ code: 'PLOT_TREE_MISSING', message: '剧情树已不存在' });
        tree = existing;
        const root = await manager
          .getRepository(PlotNodeEntity)
          .findOneBy({ id: payload.target.root_node_id, tree_id: tree.id });
        if (!root) throw new ConflictException({ code: 'PLOT_NODE_MISSING', message: '挂载节点已不存在' });
        const branch = await this.branches.createBranchInTransaction(manager, tree, {
          parent_node_id: root.id,
          parent_branch_id: root.branch_id,
          name: payload.target.branch_name
        });
        branchId = branch.id;
      }

      // 应用节拍 = 全部节拍 - 跳过项，顺序与预览链一致
      const skipped = new Set(payload.skipped_orders);
      const applied = payload.beats.filter((beat) => !skipped.has(beat.order));
      const nodeRepository = manager.getRepository(PlotNodeEntity);
      const created: PlotNodeEntity[] = [];
      let parentId: string | null = null;
      for (const [index, preview] of payload.preview.entries()) {
        const beat = applied[index];
        // 分支模式首节拍 parent_id 为空，挂载点由 plot_branches.parent_node_id 维护（M3c-4 分支隔离）
        const node: PlotNodeEntity = await nodeRepository.save(
          nodeRepository.create({
            id: randomUUID(),
            tree_id: tree.id,
            parent_id: parentId,
            sibling_order: 0,
            title: preview.title,
            summary: preview.summary || null,
            content: '',
            attributes: {
              status: '未落笔',
              template_entry_id: payload.template_entry_id,
              ...(beat ? { beat_order: beat.order } : {})
            },
            position_x: 0,
            position_y: 0,
            group_id: null,
            branch_id: branchId,
            origin: 'template'
          })
        );
        created.push(node);
        parentId = node.id;
      }

      tree.version = payload.target.mode === 'tree' ? 2 : tree.version + 1;
      tree.updated_at = new Date();
      await manager.getRepository(PlotTreeEntity).save(tree);

      if (this.versions) {
        await this.versions.recordVersion(manager, tree, authorId, {
          change_type: 'auto',
          note: '模板落树'
        });
      }

      const committed = {
        branch_id: branchId,
        node_ids: created.map((node) => node.id),
        version: tree.version
      };
      draft.payload = { ...payload, committed } as unknown as Record<string, unknown>;
      draft.status = 'committed';
      await manager.getRepository(PlotGenerationDraftEntity).save(draft);

      await this.audit.record(
        authorId,
        'plot_template_commit',
        'plot_generation',
        draft.id,
        {
          template_entry_id: payload.template_entry_id,
          target_mode: payload.target.mode,
          branch_id: branchId,
          node_count: created.length,
          skipped_orders: payload.skipped_orders,
          version: tree.version
        },
        workId,
        manager
      );

      return {
        draft_id: draft.id,
        branch_id: branchId,
        node_ids: created.map((node) => node.id),
        skipped_orders: payload.skipped_orders,
        version: tree.version
      };
    });
    return result;
  }

  async discard(authorId: string, workId: string, draftId: string): Promise<{ draft: PlotTemplateDraft }> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const draft = await this.lockDraft(manager, workId, draftId);
      if (draft.status === 'committed') {
        throw new ConflictException({ code: 'PLOT_TEMPLATE_DRAFT_COMMITTED', message: '草稿已提交，不能丢弃' });
      }
      if (draft.status !== 'discarded') {
        draft.status = 'discarded';
        await manager.getRepository(PlotGenerationDraftEntity).save(draft);
      }
      await this.audit.record(
        authorId,
        'plot_template_discard',
        'plot_generation',
        draft.id,
        { template_entry_id: (draft.payload as unknown as PlotTemplateDraftPayload).template_entry_id },
        workId,
        manager
      );
      return { draft: mapDraft(draft) };
    });
  }
}
