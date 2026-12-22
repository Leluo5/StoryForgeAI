import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource, In } from 'typeorm';
import type {
  Character,
  CharacterDossier,
  CharacterExportFile,
  CharacterImportFile,
  CharacterImportConflict,
  CharacterImportProfileWarning,
  CharacterImportArcWarning,
  CharacterImportSummary,
  CharacterImportCommitRequest
} from '@storyforge/contracts';
import { characterProfileOverrideKeySchema } from '@storyforge/contracts';
import type { PortabilityMode } from '../database/character-enums';
import { ChapterEntity } from '../database/chapter.entity';
import { CharacterAliasEntity } from '../database/character-alias.entity';
import { CharacterEntity } from '../database/character.entity';
import { CharacterGrowthEventEntity } from '../database/character-growth-event.entity';
import { CharacterArcEntity } from '../database/character-arc.entity';
import { CharacterArcStageEntity } from '../database/character-arc-stage.entity';
import { CharacterPortabilityJobEntity } from '../database/character-portability-job.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { CharacterRelationTypeEntity } from '../database/character-relation-type.entity';
import { CharacterTextAnchorEntity } from '../database/character-text-anchor.entity';
import { CharacterViewEntity } from '../database/character-view.entity';
import { CharacterViewNodeEntity } from '../database/character-view-node.entity';
import { KnowledgeEntryEntity } from '../database/knowledge-entry.entity';
import { KnowledgeWorkRefEntity } from '../database/knowledge-work-ref.entity';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from '../revision/audit.service';
import { env } from '../config/env';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { computePairKey } from './character-candidate.normalize';
import { CharacterProfileResolver } from './character-profile.resolver';
import { RELATION_COLOR_PALETTE } from './character-relation.service';
import { CharacterGraphEventBus } from './character-graph.events';
import { CharacterViewService } from './character-view.service';

// F2 §3.5、§4.8、§5.9、§8.1 角色域导入导出服务
// - export：active+archived（不含 merged）、被使用关系类型+自定义、视图有坐标、锚点无 hash
// - previewImport：零写入业务表，只写 job 表，返回 conflicts
// - commitImport：单事务，校验 preview 归属+版本，幂等重放，失败整体回滚
// - RA-0 T05 §6.4：schema_version 升 3（导出恒写 3，v1/v2 仍可导入）；v3 linked 条目复用 T04
//   来源校验，校验不过转 detached 用 profile_snapshot 补齐并记 profile_link_warnings

interface ExportOptions {
  include_archived?: boolean; // 默认 true
  include_anchors?: boolean; // 默认 true
}

interface ImportPreviewInput {
  file: CharacterImportFile;
  idempotency_key?: string;
}

interface CharacterImportResolutionLocal {
  local_id: string;
  action: 'create' | 'merge' | 'keep_independent';
  target_character_id?: string;
}

/** 批次 1 T1.3：导入提交产出的图谱变更（事务提交后据此发布事件） */
interface ImportGraphChanges {
  /** 本次新建的 active 角色（已进入默认视图） */
  characterIds: string[];
  /** 本次新建的关系；sourceId 为 edge_upsert 的 character_id 口径 */
  relations: Array<{ relationId: string; sourceId: string }>;
}

function emptyImportGraphChanges(): ImportGraphChanges {
  return { characterIds: [], relations: [] };
}

interface ImportCommitInput {
  preview_job_id: string;
  file: CharacterImportFile;
  idempotency_key: string;
  mode: PortabilityMode;
  confirm_overwrite?: boolean;
  resolutions: CharacterImportResolutionLocal[];
}

interface CharacterImportPreviewResponseLocal {
  preview_job_id: string;
  summary: CharacterImportSummary;
  conflicts: CharacterImportConflict[];
}

// RA-0 T05 §6.4：作品视图/快照列（name 外的 12 项资料，与 character.service PROFILE_SNAPSHOT_COLUMNS 对齐）
const PROFILE_SNAPSHOT_COLUMNS = [
  'identity',
  'age',
  'gender',
  'country_region',
  'faith',
  'faction',
  'race',
  'occupation',
  'age_band',
  'attributes',
  'personality',
  'experience'
] as const;

// 导出/快照视图 = dossier 去掉 name（name 始终取条目 name 字段，§6.4）
type CharacterWorkView = Omit<CharacterDossier, 'name'>;

@Injectable()
export class CharacterPortabilityService {
  // RA-0 T05：导出取合并视图 / 导入回写列快照用（与 character.service 相同，内部 new 不走 DI）
  private readonly profileResolver: CharacterProfileResolver;

  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService,
    /** 批次 4：CHARACTER_PROFILE_LINKING 运行态判定（透传给合并读取/快照层）；缺省注入时回落 env */
    @Optional()
    @Inject(RuntimeFlagsService)
    private readonly runtimeFlags: RuntimeFlagsService | null = null,
    /** 批次 1 T1.3：导入提交后发布图事件；缺省注入（单测直接 new）时不发布 */
    @Optional()
    @Inject(CharacterGraphEventBus)
    private readonly graphEvents: CharacterGraphEventBus | null = null,
    /** 批次 1 T1.3：导入新建角色补默认视图成员（同事务）；缺省注入时不写视图 */
    @Optional()
    @Inject(CharacterViewService)
    private readonly views: CharacterViewService | null = null
  ) {
    this.profileResolver = new CharacterProfileResolver(this.dataSource, this.runtimeFlags);
  }

  /** 批次 4：开关只决定合并读取与导入快照是否发生，不改导入导出本身 */
  private async profileLinkingEnabled(authorId: string, workId: string): Promise<boolean> {
    if (!this.runtimeFlags) return env.CHARACTER_PROFILE_LINKING;
    return this.runtimeFlags.isEnabled('CHARACTER_PROFILE_LINKING', { authorId, workId });
  }

  private async assertOwnedWork(manager: EntityManager, authorId: string, workId: string): Promise<void> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  // ──────────────────── 1. 导出 ────────────────────

  async export(
    authorId: string,
    workId: string,
    options: ExportOptions = {}
  ): Promise<CharacterExportFile> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const work = await manager.getRepository(WorkEntity).findOneByOrFail({ id: workId });

    const includeArchived = options.include_archived !== false; // 默认 true
    const includeAnchors = options.include_anchors !== false;

    const charRepo = manager.getRepository(CharacterEntity);
    const charFilter: Record<string, unknown> = { work_id: workId };
    if (includeArchived) {
      charFilter['status'] = In(['active', 'archived']);
    } else {
      charFilter['status'] = 'active';
    }
    const characters = await charRepo.find({ where: charFilter });

    // 分配 local_id
    const localIdMap = new Map<string, string>();
    characters.forEach((c, idx) => localIdMap.set(c.id, `chr_${idx.toString(36)}`));

    // aliases
    const aliasRepo = manager.getRepository(CharacterAliasEntity);
    const aliases = await aliasRepo.find({ where: { work_id: workId, character_id: In([...localIdMap.keys()]) } });
    const aliasesById = new Map<string, CharacterAliasEntity[]>();
    for (const alias of aliases) {
      const list = aliasesById.get(alias.character_id) ?? [];
      list.push(alias);
      aliasesById.set(alias.character_id, list);
    }

    // RA-0 T05 §6.4：导出前先用 resolver 取合并结果；开关关闭时返回空 Map → 退化为现状列视图
    const resolutions = await this.profileResolver.resolve(authorId, workId, characters, aliasesById);

    // relations + types（只保留两端都在导出范围内的关系）
    const relRepo = manager.getRepository(CharacterRelationEntity);
    const rels = await relRepo.find({ where: { work_id: workId } });
    const exportedRels = rels.filter(
      (r) => localIdMap.has(r.source_id) && localIdMap.has(r.target_id)
    );
    const usedTypeIds = new Set(exportedRels.map((r) => r.type_id));

    const typeRepo = manager.getRepository(CharacterRelationTypeEntity);
    const allTypes = await typeRepo.find({ where: { work_id: workId } });
    // 被使用（usedTypeIds）+ 自定义（is_builtin=false）
    const exportedTypes = allTypes.filter(
      (t) => usedTypeIds.has(t.id) || !t.is_builtin
    );

    // growth events（character_id 在导出范围内）
    const growthRepo = manager.getRepository(CharacterGrowthEventEntity);
    const growths = await growthRepo.find({ where: { work_id: workId, character_id: In([...localIdMap.keys()]) } });

    // M3c-6 T14：弧光与阶段（导出全部状态；阶段 local_id 供成长事件绑定引用）
    const arcRepo = manager.getRepository(CharacterArcEntity);
    const arcRows = await arcRepo.find({
      where: { work_id: workId, character_id: In([...localIdMap.keys()]) },
      order: { created_at: 'ASC' }
    });
    const arcStages = arcRows.length
      ? await manager
          .getRepository(CharacterArcStageEntity)
          .find({ where: { arc_id: In(arcRows.map((arc) => arc.id)) }, order: { position: 'ASC' } })
      : [];
    const stageLocalId = new Map<string, string>();
    arcStages.forEach((stage, index) => stageLocalId.set(stage.id, `stg_${index.toString(36)}`));

    // views + nodes（只导出有坐标 x/y 都非空的视图）
    const viewRepo = manager.getRepository(CharacterViewEntity);
    const nodeRepo = manager.getRepository(CharacterViewNodeEntity);
    const viewsAll = await viewRepo.find({ where: { work_id: workId } });
    const nodesAll = await nodeRepo.find({ where: { view_id: In([...viewsAll.map((v) => v.id)]) } });
    const nodesByView = new Map<string, typeof nodesAll>();
    for (const n of nodesAll) {
      const arr = nodesByView.get(n.view_id) ?? [];
      arr.push(n);
      nodesByView.set(n.view_id, arr);
    }
    const exportedViews = viewsAll
      .map((v) => {
        const nodes = nodesByView.get(v.id) ?? [];
        const layout = nodes
          .filter((n) => n.x !== null && n.y !== null && localIdMap.has(n.character_id))
          .map((n) => ({
            character_local_id: localIdMap.get(n.character_id)!,
            x: n.x as number,
            y: n.y as number
          }));
        if (layout.length === 0) return null; // 只导出有坐标
        return { name: v.name, filters: v.filters ?? {}, layout };
      })
      .filter((v): v is NonNullable<typeof v> => v !== null);

    // anchors（不含 excerpt_hash）
    let anchors: Array<Record<string, unknown>> = [];
    if (includeAnchors) {
      const anchorRepo = manager.getRepository(CharacterTextAnchorEntity);
      const aRows = await anchorRepo.find({
        where: {
          work_id: workId,
          character_id: In([...localIdMap.keys()]),
          status: In(['active', 'dismissed', 'invalid'])
        }
      });
      anchors = aRows.map((a) => ({
        character_local_id: localIdMap.get(a.character_id),
        chapter_id: a.chapter_id,
        paragraph_pid: a.paragraph_pid,
        excerpt: a.excerpt,
        status: a.status
        // 不含 excerpt_hash
      }));
    }

    const result: CharacterExportFile = {
      schema_version: 3, // RA-0 T05：导出恒为最新版（v1/v2 仍可导入）
      exported_at: new Date().toISOString(),
      work: { id: workId, title: work.title },
      relation_types: exportedTypes.map((t) => ({
        code: t.code,
        label: t.label,
        group_key: t.group_key,
        group_label: t.group_label,
        directed: t.directed,
        reverse_label: t.reverse_label,
        is_builtin: t.is_builtin
      })),
      characters: characters.map((c, idx) => {
        // linked：作品视图取 resolver 合并结果，不直接导出现有列；detached/开关关闭：退化为现状列视图
        const view = this.pickWorkView(c, resolutions.get(c.id)?.merged ?? {});
        return {
          local_id: `chr_${idx.toString(36)}`,
          name: c.name,
          ...view,
          aliases: aliases
            .filter((a) => a.character_id === c.id)
            .map((a) => a.alias),
          origin: c.origin,
          profile_mode: c.profile_mode,
          ...(c.source_character_id ? { source_character_id: c.source_character_id } : {}),
          profile_overrides: this.pickProfileOverrides(c.profile_overrides),
          // profile_snapshot：截断后的作品视图（与条目资料字段同形），导入回退 detached 时据此补齐
          profile_snapshot: view
        };
      }),
      relations: exportedRels.map((r) => ({
        source_local_id: localIdMap.get(r.source_id)!,
        target_local_id: localIdMap.get(r.target_id)!,
        type_code: allTypes.find((t) => t.id === r.type_id)!.code,
        directed: r.directed,
        label: r.label,
        reverse_label: r.reverse_label ?? undefined,
        color: r.color,
        line_style: r.line_style,
        tag: r.tag,
        origin: r.origin
      })),
      growth_events: growths.map((g) => ({
        character_local_id: localIdMap.get(g.character_id)!,
        title: g.title,
        content: g.content,
        event_time: g.event_time ?? undefined,
        plot_node_title: g.plot_node_title ?? undefined,
        chapter_title: null, // 旧版本事件 chapter_id 可能为空
        ...(g.arc_stage_id && stageLocalId.has(g.arc_stage_id)
          ? { arc_stage_local_id: stageLocalId.get(g.arc_stage_id) }
          : {}),
        origin: g.origin
      })),
      arcs: arcRows.map((arc) => ({
        character_local_id: localIdMap.get(arc.character_id)!,
        name: arc.name,
        description: arc.description,
        status: arc.status,
        stages: arcStages
          .filter((stage) => stage.arc_id === arc.id)
          .sort((a, b) => a.position - b.position)
          .map((stage) => ({
            local_id: stageLocalId.get(stage.id)!,
            name: stage.name,
            position: stage.position,
            description: stage.description
          }))
      })),
      views: exportedViews,
      anchors: anchors as never
    };

    await this.audit.record(
      authorId, 'character_portability_export', 'character_portability_job', workId,
      { character_count: characters.length, relation_count: exportedRels.length },
      workId
    );
    return result;
  }

  // ──────────────────── 2. preview 导入 ────────────────────

  async previewImport(
    authorId: string,
    workId: string,
    input: ImportPreviewInput
  ): Promise<CharacterImportPreviewResponseLocal> {
    return this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);
      const jobRepo = manager.getRepository(CharacterPortabilityJobEntity);

      // 幂等：同 idempotency_key 重放返回首次 preview
      if (input.idempotency_key) {
        const existing = await jobRepo.findOneBy({
          work_id: workId,
          kind: 'import_preview',
          idempotency_key: input.idempotency_key
        });
        if (existing && existing.status === 'succeeded') {
          return {
            preview_job_id: existing.id,
            // preview 永不产生 warning；旧 job（v2 时代）缺字段时归一为 []
            summary: {
              ...(existing.summary as CharacterImportSummary),
              profile_link_warnings: [],
              arc_warnings: []
            },
            conflicts: existing.conflicts as CharacterImportConflict[]
          };
        }
      }

      const conflicts: CharacterImportConflict[] = [];
      const summary: CharacterImportSummary = {
        characters: input.file.characters.length,
        relations: input.file.relations.length,
        growth_events: input.file.growth_events.length,
        views: input.file.views.length,
        relation_types: input.file.relation_types.length,
        anchors: input.file.anchors?.length ?? 0,
        restored_anchors: 0,
        discarded_anchors: 0,
        skipped_relations: 0,
        conflicts: 0,
        arcs: input.file.arcs?.length ?? 0,
        profile_link_warnings: [],
        arc_warnings: []
      };

      const charRepo = manager.getRepository(CharacterEntity);
      const existingChars = await charRepo.find({ where: { work_id: workId } });
      const nameMap = new Map<string, CharacterEntity[]>();
      for (const c of existingChars) {
        const arr = nameMap.get(c.name) ?? [];
        arr.push(c);
        nameMap.set(c.name, arr);
      }

      // 2a. 角色名冲突
      for (const fc of input.file.characters) {
        const matches = nameMap.get(fc.name);
        if (matches && matches.length > 0) {
          conflicts.push({
            type: 'character_duplicate',
            local_id: fc.local_id,
            message: `角色名 "${fc.name}" 已存在`,
            matches: matches.map((m) => ({
              character_id: m.id,
              name: m.name,
              matched_on: 'name'
            }))
          });
        }
      }

      // 2b. relation_types：目标作品已有 + file.relation_types 也有同 code → 冲突（重复）
      const typeRepo = manager.getRepository(CharacterRelationTypeEntity);
      const existingTypes = await typeRepo.find({ where: { work_id: workId } });
      const existingTypeCodes = new Set(existingTypes.map((t) => t.code));
      for (const ft of input.file.relation_types) {
        if (existingTypeCodes.has(ft.code)) {
          // 不直接冲突——关系类型冲突不是任务描述里说的；按任务描述冲突类型是 5 种
          // 但 relations 引用了未知 type_code → unknown_relation_type
        }
      }

      // 2c. relations：unknown_relation_type / duplicate_relation / dangling_relation
      const localIdToFc = new Map<string, number>(); // local_id → file index
      input.file.characters.forEach((c, i) => localIdToFc.set(c.local_id, i));
      const fileTypeCodes = new Set(input.file.relation_types.map((t) => t.code));
      const targetTypeCodes = new Set([...existingTypeCodes, ...fileTypeCodes]);

      const pairMap = new Map<string, number>(); // pair_key + type_code → 出现次数
      for (let i = 0; i < input.file.relations.length; i++) {
        const r = input.file.relations[i]!;
        if (!targetTypeCodes.has(r.type_code)) {
          conflicts.push({
            type: 'unknown_relation_type',
            local_id: `${i}`,
            message: `关系类型 code "${r.type_code}" 不存在于目标作品`
          });
          continue;
        }
        if (!localIdToFc.has(r.source_local_id) || !localIdToFc.has(r.target_local_id)) {
          conflicts.push({
            type: 'dangling_relation',
            local_id: `${i}`,
            message: '关系引用了不存在的角色 local_id'
          });
          continue;
        }
        const pair = [r.source_local_id, r.target_local_id].sort().join('~') + '|' + r.type_code;
        const cnt = (pairMap.get(pair) ?? 0) + 1;
        pairMap.set(pair, cnt);
        if (cnt > 1) {
          conflicts.push({
            type: 'duplicate_relation',
            local_id: `${i}`,
            message: '关系重复（同对角色+同类型）'
          });
        }
      }

      // 2d. views：name 冲突
      const viewRepo = manager.getRepository(CharacterViewEntity);
      const existingViews = await viewRepo.find({ where: { work_id: workId } });
      const existingViewNames = new Set(existingViews.map((v) => v.name));
      for (const fv of input.file.views) {
        if (existingViewNames.has(fv.name)) {
          conflicts.push({
            type: 'view_name_conflict',
            local_id: fv.name,
            message: `视图名 "${fv.name}" 已存在`
          });
        }
      }

      summary.conflicts = conflicts.length;

      // 写 job 表（这是唯一写入）
      const jobRepo2 = manager.getRepository(CharacterPortabilityJobEntity);
      const job = await jobRepo2.save(
        jobRepo2.create({
          id: randomUUID(),
          work_id: workId,
          kind: 'import_preview',
          status: 'succeeded',
          schema_version: input.file.schema_version,
          mode: null,
          idempotency_key: input.idempotency_key ?? null,
          summary,
          conflicts,
          error: null
        })
      );
      await manager.update(
        CharacterPortabilityJobEntity,
        { id: job.id },
        { finished_at: new Date() }
      );

      await this.audit.record(
        authorId, 'character_portability_preview', 'character_portability_job', job.id,
        { conflict_count: conflicts.length, character_count: summary.characters },
        workId, manager
      );

      return { preview_job_id: job.id, summary, conflicts };
    });
  }

  // ──────────────────── 3. commit 导入 ────────────────────

  async commitImport(
    authorId: string,
    workId: string,
    input: ImportCommitInput
  ): Promise<CharacterImportSummary> {
    const committed = await this.dataSource.transaction(async (manager) => {
      await this.assertOwnedWork(manager, authorId, workId);

      // 3a. 幂等：同 idempotency_key 重放返回首次结果
      const jobRepo = manager.getRepository(CharacterPortabilityJobEntity);
      const existing = await jobRepo.findOneBy({
        work_id: workId,
        kind: 'import_commit',
        idempotency_key: input.idempotency_key
      });
      if (existing) {
        if (existing.status === 'succeeded') {
          // 旧 job（v2 时代）summary 缺 profile_link_warnings → 归一为 []
          const replayed = existing.summary as CharacterImportSummary & {
            profile_link_warnings?: CharacterImportProfileWarning[];
          };
          // 重放不重复发事件：首次提交已发布
          return {
            summary: { ...replayed, profile_link_warnings: replayed.profile_link_warnings ?? [] },
            graph: emptyImportGraphChanges()
          };
        }
        // failed → 允许重试覆盖
      }

      // 3b. 校验 preview_job_id 归属 + 版本
      const preview = await jobRepo.findOneBy({ id: input.preview_job_id, work_id: workId });
      if (!preview || preview.kind !== 'import_preview') {
        throw new NotFoundException('预览作业不存在或不归属本作品');
      }
      if (preview.schema_version !== input.file.schema_version) {
        throw new ConflictException({
          code: 'PORTABILITY_SCHEMA_MISMATCH',
          message: '预览与提交的 schema_version 不一致'
        });
      }

      // 3c. replace 模式必须 confirm_overwrite
      if (input.mode === 'replace' && !input.confirm_overwrite) {
        throw new ConflictException({
          code: 'PORTABILITY_REPLACE_UNCONFIRMED',
          message: 'replace 模式必须显式 confirm_overwrite=true'
        });
      }

      // 3d. 校验 resolution 覆盖全部 conflict
      const unresolved = (preview.conflicts as CharacterImportConflict[]).filter(
        (c) => c.type === 'character_duplicate'
      );
      const localIdResolved = new Set(input.resolutions.map((r) => r.local_id));
      const missingRes = unresolved.find((c) => !localIdResolved.has(c.local_id!));
      if (missingRes) {
        throw new ConflictException({
          code: 'PORTABILITY_MISSING_RESOLUTION',
          message: `冲突角色 ${missingRes.local_id} 未指定 resolution`
        });
      }

      const previewId = preview.id;
      const job = await jobRepo.save(
        jobRepo.create({
          id: randomUUID(),
          work_id: workId,
          kind: 'import_commit',
          status: 'succeeded',
          schema_version: input.file.schema_version,
          mode: input.mode,
          idempotency_key: input.idempotency_key,
          summary: {},
          conflicts: preview.conflicts,
          error: null
        })
      );

      try {
        const outcome = await this.doImport(manager, authorId, workId, input);
        job.summary = outcome.summary as unknown as Record<string, unknown>;
        job.finished_at = new Date();
        await jobRepo.save(job);

        await this.audit.record(
          authorId, 'character_portability_commit', 'character_portability_job', job.id,
          { mode: input.mode, summary: outcome.summary }, workId, manager
        );
        return outcome;
      } catch (err) {
        job.status = 'failed';
        job.error = {
          code: 'PORTABILITY_COMMIT_FAILED',
          message: err instanceof Error ? err.message : String(err)
        };
        job.finished_at = new Date();
        await jobRepo.save(job);
        throw err;
      }
    });
    // 批次 1 T1.3：事务提交后再发布图事件，避免回滚时产生幽灵事件
    await this.publishImportEvents(workId, committed.graph);
    return committed.summary;
  }

  /**
   * 批次 1 T1.3：导入提交的图事件。
   * - 新建 active 角色 → node_upsert（同一事务内已进入默认视图）
   * - 新建关系 → edge_upsert（character_id = 关系源角色）
   */
  private async publishImportEvents(workId: string, graph: ImportGraphChanges): Promise<void> {
    for (const characterId of graph.characterIds) {
      await this.graphEvents?.publish({
        workId,
        type: 'node_upsert',
        characterId,
        source: 'character',
        reason: 'character_imported'
      });
    }
    for (const relation of graph.relations) {
      await this.graphEvents?.publish({
        workId,
        type: 'edge_upsert',
        characterId: relation.sourceId,
        relationId: relation.relationId,
        source: 'relation',
        reason: 'relation_imported'
      });
    }
  }

  // ──────────────────── 核心导入逻辑（在调用方 transaction 内） ────────────────────

  /** 作业详情（跨作品 404） */
  async getJob(
    authorId: string,
    workId: string,
    jobId: string
  ): Promise<CharacterPortabilityJobEntity> {
    const manager = this.dataSource.manager;
    await this.assertOwnedWork(manager, authorId, workId);
    const job = await manager
      .getRepository(CharacterPortabilityJobEntity)
      .findOneBy({ id: jobId, work_id: workId });
    if (!job) throw new NotFoundException('导入导出作业不存在');
    return job;
  }

  private async doImport(
    manager: EntityManager,
    authorId: string,
    workId: string,
    input: ImportCommitInput
  ): Promise<{ summary: CharacterImportSummary; graph: ImportGraphChanges }> {
    const f = input.file;

    // replace 清空角色域
    if (input.mode === 'replace') {
      await this.clearCharacterDomain(manager, workId);
    }

    const charRepo = manager.getRepository(CharacterEntity);
    const aliasRepo = manager.getRepository(CharacterAliasEntity);
    const typeRepo = manager.getRepository(CharacterRelationTypeEntity);
    const relRepo = manager.getRepository(CharacterRelationEntity);
    const growthRepo = manager.getRepository(CharacterGrowthEventEntity);
    const viewRepo = manager.getRepository(CharacterViewEntity);
    const nodeRepo = manager.getRepository(CharacterViewNodeEntity);
    const anchorRepo = manager.getRepository(CharacterTextAnchorEntity);
    const chapterRepo = manager.getRepository(ChapterEntity);
    const workRepo = manager.getRepository(WorkEntity);

    const work = await workRepo.findOneByOrFail({ id: workId });

    // 1. 解析 resolution
    const resolutionMap = new Map<string, CharacterImportResolutionLocal>();
    for (const r of input.resolutions) resolutionMap.set(r.local_id, r);

    // RA-0 T05 §6.4：linked 来源校验失败的逐条 warning（进 import summary）
    const profileLinkWarnings: CharacterImportProfileWarning[] = [];

    // 2. 导入角色 + 建 local_id → target UUID 映射
    const localToTargetId = new Map<string, string>();
    const graph: ImportGraphChanges = emptyImportGraphChanges();
    let characterCount = 0;
    for (const fc of f.characters) {
      const resolution = resolutionMap.get(fc.local_id);
      let targetId: string;

      // RA-0 T05 §6.4：v3 linked 条目复用 T04 来源校验（不绕过）；v1/v2、merge、校验不过一律 detached
      const isMerge = resolution?.action === 'merge' && !!resolution.target_character_id;
      const declaredLinked = f.schema_version === 3 && fc.profile_mode === 'linked';
      const importView = this.pickImportView(fc);
      let linkSource: KnowledgeEntryEntity | null = null;
      if (declaredLinked && !isMerge) {
        if (!fc.source_character_id) {
          profileLinkWarnings.push({
            local_id: fc.local_id,
            code: 'CHARACTER_PROFILE_SOURCE_MISSING',
            message: 'linked 条目缺少 source_character_id，转 detached 导入'
          });
        } else {
          linkSource = await this.resolveImportLinkSource(
            manager, authorId, workId, fc.source_character_id, profileLinkWarnings, fc.local_id
          );
        }
      }

      if (resolution?.action === 'merge' && resolution.target_character_id) {
        // 合并：只填空字段
        const target = await charRepo.findOneBy({ id: resolution.target_character_id, work_id: workId });
        if (!target) {
          throw new BadRequestException(`merge 目标角色不存在：${resolution.target_character_id}`);
        }
        let changed = false;
        const authorFields = ['identity', 'age', 'gender'] as const;
        for (const field of authorFields) {
          const val = fc[field];
          if (val !== undefined && val !== null && (target[field] === null || target[field] === '' || target[field] === undefined)) {
            (target as unknown as Record<string, unknown>)[field] = val;
            changed = true;
          }
        }
        if (fc.personality && !target.personality) {
          target.personality = fc.personality;
          changed = true;
        }
        if (fc.experience && !target.experience) {
          target.experience = fc.experience;
          changed = true;
        }
        if (fc.age_band && !target.age_band) {
          target.age_band = fc.age_band;
          changed = true;
        }
        if (changed) target.version = target.version + 1;
        await charRepo.save(target);
        targetId = target.id;
      } else if (resolution?.action === 'keep_independent') {
        // keep_independent：重名但独立建（需要避免 name_key 冲突，这里简单加后缀；真实业务建议强制改名）
        targetId = randomUUID();
        const baseName = fc.name;
        let name = baseName;
        let suffix = 1;
        while (await charRepo.findOneBy({ work_id: workId, name })) {
          name = `${baseName} (导入${suffix++})`;
        }
        const saved = await charRepo.save(
          charRepo.create({
            id: targetId, work_id: workId,
            name, name_key: this.normalize(name),
            // RA-0 T05 §6.4：资料字段取作品视图（profile_snapshot 优先、条目字段兜底）
            ...importView,
            avatar_asset_id: null,
            status: 'active',
            merged_into_id: null,
            archived_at: null,
            archived_by: null,
            origin: 'import',
            // 分流（§6.1 同 T04）：linked 写来源+覆盖+链接时间，detached 三列保持默认
            profile_mode: linkSource ? 'linked' : 'detached',
            source_character_id: linkSource?.id ?? null,
            profile_overrides: linkSource ? (fc.profile_overrides ?? {}) : {},
            profile_linked_at: linkSource ? new Date() : null,
            version: 1
          })
        );
        targetId = saved.id;
        graph.characterIds.push(saved.id);
        // linked 收尾：global 来源补 work_ref + resolver 回写列快照
        if (linkSource) await this.finalizeLinkedImport(manager, authorId, workId, linkSource, saved);
      } else {
        // create：正常新建；若目标作品已有同名（但没给 resolution），则重名导入（replace 模式清空了就正常）
        targetId = randomUUID();
        const saved = await charRepo.save(
          charRepo.create({
            id: targetId, work_id: workId,
            name: fc.name, name_key: this.normalize(fc.name),
            // RA-0 T05 §6.4：资料字段取作品视图（profile_snapshot 优先、条目字段兜底）
            ...importView,
            avatar_asset_id: null,
            status: 'active',
            merged_into_id: null,
            archived_at: null,
            archived_by: null,
            origin: fc.origin ?? 'import',
            // 分流（§6.1 同 T04）：linked 写来源+覆盖+链接时间，detached 三列保持默认
            profile_mode: linkSource ? 'linked' : 'detached',
            source_character_id: linkSource?.id ?? null,
            profile_overrides: linkSource ? (fc.profile_overrides ?? {}) : {},
            profile_linked_at: linkSource ? new Date() : null,
            version: 1
          })
        );
        targetId = saved.id;
        graph.characterIds.push(saved.id);
        // linked 收尾：global 来源补 work_ref + resolver 回写列快照
        if (linkSource) await this.finalizeLinkedImport(manager, authorId, workId, linkSource, saved);
      }
      localToTargetId.set(fc.local_id, targetId);
      characterCount++;

      // aliases
      if (fc.aliases && fc.aliases.length) {
        for (const alias of fc.aliases) {
          const existing = await aliasRepo.findOneBy({ work_id: workId, character_id: targetId, alias });
          if (!existing) {
            await aliasRepo.save(
              aliasRepo.create({
                id: randomUUID(), work_id: workId, character_id: targetId,
                alias, alias_key: this.normalize(alias)
              })
            );
          }
        }
      }
    }

    // 2b. 批次 1 T1.3：导入新建的 active 角色一律进入默认视图
    //     （导出视图只覆盖有坐标的角色，未出现在视图里的角色也要可见）
    await this.views?.addDefaultViewMembers(manager, workId, graph.characterIds);

    // 3. 关系类型：file 里 code 不存在的新建
    const existingTypes = await typeRepo.find({ where: { work_id: workId } });
    const typeByCode = new Map(existingTypes.map((t) => [t.code, t]));
    for (const ft of f.relation_types) {
      if (typeByCode.has(ft.code)) continue;
      const saved = await typeRepo.save(
        typeRepo.create({
          id: randomUUID(), work_id: workId,
          code: ft.code, label: ft.label,
          group_key: ft.group_key, group_label: ft.group_label,
          directed: ft.directed, reverse_label: ft.reverse_label ?? null,
          is_builtin: ft.is_builtin, sort_order: 100
        })
      );
      typeByCode.set(ft.code, saved);
    }

    // 4. 关系：pair_key + type_id 撞 → skip
    let relationCount = 0;
    let skippedRelations = 0;
    const exportedRelKeys = new Set<string>();
    for (const r of f.relations) {
      const sourceId = localToTargetId.get(r.source_local_id);
      const targetId = localToTargetId.get(r.target_local_id);
      if (!sourceId || !targetId) {
        skippedRelations++;
        continue;
      }
      const type = typeByCode.get(r.type_code);
      if (!type) {
        skippedRelations++;
        continue;
      }
      const pairKey = computePairKey(sourceId, targetId);
      const existing = await relRepo.findOneBy({ work_id: workId, pair_key: pairKey, type_id: type.id });
      if (existing || exportedRelKeys.has(pairKey + '|' + type.id)) {
        skippedRelations++;
        continue;
      }
      const color = r.color ?? RELATION_COLOR_PALETTE[(relationCount + existingTypes.length) % RELATION_COLOR_PALETTE.length]!;
      const savedRelation = await relRepo.save(
        relRepo.create({
          id: randomUUID(), work_id: workId,
          source_id: sourceId, target_id: targetId, type_id: type.id,
          directed: r.directed, pair_key: pairKey,
          label: r.label, reverse_label: r.reverse_label ?? null,
          color, line_style: r.line_style ?? 'solid',
          tag: r.tag ?? r.label, origin: r.origin ?? 'import'
        })
      );
      graph.relations.push({ relationId: savedRelation.id, sourceId });
      exportedRelKeys.add(pairKey + '|' + type.id);
      relationCount++;
    }

    // 5. 弧光 → 阶段（设计 §6.5 导入顺序）；仅 active 弧光的阶段可被事件绑定
    const arcRepo = manager.getRepository(CharacterArcEntity);
    const arcStageRepo = manager.getRepository(CharacterArcStageEntity);
    const arcWarnings: CharacterImportArcWarning[] = [];
    const stageLocalToTarget = new Map<string, string>();
    let arcCount = 0;
    for (const fa of f.arcs ?? []) {
      const charId = localToTargetId.get(fa.character_local_id);
      if (!charId) continue;
      let status = fa.status;
      if (status === 'active') {
        const existingActive = await arcRepo.findOneBy({ character_id: charId, status: 'active' });
        if (existingActive) {
          // 合并导入：保留目标角色已有 active 弧光，源弧光按归档处理（不映射阶段绑定）
          status = 'archived';
          arcWarnings.push({
            code: 'CHARACTER_ARC_ACTIVE_CONFLICT',
            message: `角色 ${fa.character_local_id} 已有 active 弧光，导入弧光「${fa.name}」按归档处理，事件绑定不恢复`
          });
        }
      }
      const arc = await arcRepo.save(
        arcRepo.create({
          id: randomUUID(), work_id: workId, character_id: charId,
          name: fa.name, description: fa.description, status,
          created_by: authorId
        })
      );
      for (const stage of [...fa.stages].sort((a, b) => a.position - b.position)) {
        const savedStage = await arcStageRepo.save(
          arcStageRepo.create({
            id: randomUUID(), arc_id: arc.id,
            name: stage.name, position: stage.position, description: stage.description
          })
        );
        if (status === 'active') stageLocalToTarget.set(stage.local_id, savedStage.id);
      }
      arcCount++;
    }

    // 6. 成长事件（弧光阶段按 local_id 还原；缺失时记 warning 并置空，不静默丢绑定）
    let growthCount = 0;
    for (const g of f.growth_events) {
      const charId = localToTargetId.get(g.character_local_id);
      if (!charId) continue;
      let arcStageId: string | null = null;
      if (g.arc_stage_local_id) {
        arcStageId = stageLocalToTarget.get(g.arc_stage_local_id) ?? null;
        if (!arcStageId) {
          arcWarnings.push({
            code: 'CHARACTER_ARC_STAGE_MISSING',
            message: `成长事件「${g.title}」引用的阶段 ${g.arc_stage_local_id} 未导入，绑定置空`
          });
        }
      }
      await growthRepo.save(
        growthRepo.create({
          id: randomUUID(), work_id: workId, character_id: charId,
          title: g.title, content: g.content,
          event_time: g.event_time ?? null,
          plot_node_id: null,
          plot_node_title: g.plot_node_title ?? null,
          chapter_id: null,
          arc_stage_id: arcStageId,
          status: 'active',
          archived_at: null,
          origin: g.origin ?? 'import'
        })
      );
      growthCount++;
    }

    // 7. 视图（重名 → 改名 "原名 (导入)"）
    let viewCount = 0;
    for (const fv of f.views) {
      let name = fv.name;
      let suffix = 1;
      while (await viewRepo.findOneBy({ work_id: workId, name })) {
        name = `${fv.name} (导入${suffix++})`;
      }
      const view = await viewRepo.save(
        viewRepo.create({
          id: randomUUID(), work_id: workId,
          name, is_default: false,
          filters: fv.filters ?? {},
          version: 1, sort_order: 1000 + suffix
        })
      );
      // layout nodes
      for (const layoutItem of fv.layout) {
        const charId = localToTargetId.get(layoutItem.character_local_id);
        if (!charId) continue;
        await nodeRepo.save(
          nodeRepo.create({
            id: randomUUID(), view_id: view.id, character_id: charId,
            x: layoutItem.x, y: layoutItem.y, arranged: true, sort_index: viewCount
          })
        );
      }
      viewCount++;
    }

    // 8. 锚点
    let anchorCount = 0;
    let restoredAnchors = 0;
    let discardedAnchors = 0;
    if (f.anchors && f.anchors.length) {
      const targetChapters = await chapterRepo.find({ where: { work_id: workId } });
      const chapterMap = new Map(targetChapters.map((c) => [c.id, c]));
      for (const fa of f.anchors) {
        const charId = localToTargetId.get(fa.character_local_id);
        if (!charId) {
          discardedAnchors++;
          continue;
        }
        const chapter = chapterMap.get(fa.chapter_id);
        if (!chapter) {
          // 跨作品 chapter_id 不属于目标作品 → discard
          discardedAnchors++;
          continue;
        }
        // 校验 pid 存在
        const doc = chapter.document as unknown as Record<string, unknown>;
        const hasPid = this.docHasPid(doc, fa.paragraph_pid);
        if (!hasPid) {
          discardedAnchors++;
          continue;
        }
        const existingAnchor = await anchorRepo.findOneBy({
          work_id: workId, character_id: charId, chapter_id: chapter.id, paragraph_pid: fa.paragraph_pid
        });
        if (existingAnchor) {
          restoredAnchors++;
          // 如果原状态是 invalid 且现在导入是 active → 复活
          if (existingAnchor.status === 'invalid') {
            existingAnchor.status = fa.status ?? 'active';
            existingAnchor.invalid_reason = null;
            existingAnchor.excerpt = fa.excerpt;
            await anchorRepo.save(existingAnchor);
          }
          continue;
        }
        await anchorRepo.save(
          anchorRepo.create({
            id: randomUUID(), work_id: workId,
            character_id: charId, chapter_id: chapter.id,
            scan_id: randomUUID(), // 不建真实 scan 关系（只是导入）
            paragraph_pid: fa.paragraph_pid,
            matched_name: '',
            excerpt: fa.excerpt,
            excerpt_hash: '', // 导入时无 hash
            status: fa.status ?? 'active',
            invalid_reason: null,
            dismissed_at: null,
            dismissed_by: null
          })
        );
        anchorCount++;
      }
    }

    return {
      summary: {
        characters: characterCount,
        relations: relationCount,
        growth_events: growthCount,
        views: viewCount,
        relation_types: typeByCode.size - existingTypes.length,
        anchors: anchorCount,
        restored_anchors: restoredAnchors,
        discarded_anchors: discardedAnchors,
        skipped_relations: skippedRelations,
        conflicts: 0,
        arcs: arcCount,
        profile_link_warnings: profileLinkWarnings,
        arc_warnings: arcWarnings
      },
      graph
    };
  }

  private async clearCharacterDomain(manager: EntityManager, workId: string): Promise<void> {
    const viewRepo = manager.getRepository(CharacterViewEntity);
    const views = await viewRepo.find({ where: { work_id: workId } });
    const viewIds = views.map((v) => v.id);
    if (viewIds.length) {
      await manager.getRepository(CharacterViewNodeEntity).delete({ view_id: In(viewIds) });
    }
    await manager.getRepository(CharacterTextAnchorEntity).delete({ work_id: workId });
    await manager.getRepository(CharacterGrowthEventEntity).delete({ work_id: workId });
    await viewRepo.delete({ work_id: workId });
    await manager.getRepository(CharacterRelationEntity).delete({ work_id: workId });
    await manager.getRepository(CharacterAliasEntity).delete({ work_id: workId });
    await manager.getRepository(CharacterEntity).delete({ work_id: workId });
    // relation_type 保留（builtin 不删；import 来的自定义也清空以便重新导入？这里保留 builtin + 清空自定义）
    const typeRepo = manager.getRepository(CharacterRelationTypeEntity);
    await typeRepo.delete({ work_id: workId, is_builtin: false });
  }

  private docHasPid(doc: Record<string, unknown>, pid: string): boolean {
    if (!doc || typeof doc !== 'object') return false;
    const attrs = (doc as { attrs?: { pid?: string } }).attrs;
    if (attrs && attrs.pid === pid) return true;
    const content = (doc as { content?: unknown[] }).content;
    if (Array.isArray(content)) {
      for (const child of content) {
        if (typeof child === 'object' && child !== null && this.docHasPid(child as Record<string, unknown>, pid)) {
          return true;
        }
      }
    }
    return false;
  }

  // ─────────────────── RA-0 T05 §6.4：档案链接导入导出 ───────────────────

  /** 导出作品视图：linked 且开关开取 resolver 合并结果，否则回落现状列（逐键） */
  private pickWorkView(character: CharacterEntity, merged: Partial<Character>): CharacterWorkView {
    const view: Record<string, unknown> = {};
    for (const key of PROFILE_SNAPSHOT_COLUMNS) {
      const value = merged[key];
      view[key] = value !== undefined ? value : character[key];
    }
    return view as CharacterWorkView;
  }

  /** 导出 profile_overrides：过滤 jsonb 中的未知键（对齐契约 12 键），null 保留（显式置空） */
  private pickProfileOverrides(raw: Record<string, unknown> | null): Partial<Omit<CharacterDossier, 'name'>> {
    const overrides: Record<string, unknown> = {};
    if (raw) {
      for (const key of characterProfileOverrideKeySchema.options) {
        if (raw[key] !== undefined) overrides[key] = raw[key];
      }
    }
    return overrides as Partial<Omit<CharacterDossier, 'name'>>;
  }

  /** 导入资料视图：profile_snapshot 优先（回退 detached 据此补齐），条目字段兜底（v1/v2） */
  private pickImportView(fc: CharacterImportFile['characters'][number]): CharacterWorkView {
    const snapshot = fc.profile_snapshot;
    const view: Record<string, unknown> = {};
    for (const key of PROFILE_SNAPSHOT_COLUMNS) {
      const snapValue = snapshot?.[key];
      view[key] = snapValue !== undefined ? snapValue : fc[key];
    }
    return view as CharacterWorkView;
  }

  /**
   * 导入侧来源校验：镜像 T04 character.service resolveLinkSource 语义（不绕过）。
   * 差异仅在失败不抛出——记 warning 并返回 null，由调用方转 detached（§6.4）：
   * - 不存在 / 非同作者 / entry_type≠character / 已软删 / 跨作品（作品域条目非本作品）→ NOT_FOUND
   * - structure_status 非 ready 或 structured 非空对象 → NOT_READY
   */
  private async resolveImportLinkSource(
    manager: EntityManager,
    authorId: string,
    workId: string,
    sourceId: string,
    warnings: CharacterImportProfileWarning[],
    localId: string
  ): Promise<KnowledgeEntryEntity | null> {
    const entry = await manager.getRepository(KnowledgeEntryEntity).findOneBy({ id: sourceId });
    const linkable =
      entry !== null &&
      entry.entry_type === 'character' &&
      entry.deleted_at === null &&
      entry.owner_id === authorId &&
      (entry.library_scope === 'global' ||
        (entry.library_scope === 'work' && entry.work_id === workId));
    if (!linkable) {
      warnings.push({
        local_id: localId,
        code: 'CHARACTER_PROFILE_SOURCE_NOT_FOUND',
        message: '来源档案不存在或不可链接'
      });
      return null;
    }
    const structured = entry!.structured;
    if (
      entry!.structure_status !== 'ready' ||
      structured === null ||
      typeof structured !== 'object' ||
      Array.isArray(structured) ||
      Object.keys(structured).length === 0
    ) {
      warnings.push({
        local_id: localId,
        code: 'CHARACTER_PROFILE_SOURCE_NOT_READY',
        message: '来源档案结构化未就绪，暂不能链接'
      });
      return null;
    }
    return entry!;
  }

  /** linked 导入收尾（§6.1 同 T04 create）：global 来源补 work_ref + resolver 回写列快照 */
  private async finalizeLinkedImport(
    manager: EntityManager,
    authorId: string,
    workId: string,
    entry: KnowledgeEntryEntity,
    entity: CharacterEntity
  ): Promise<void> {
    await this.ensureWorkRef(manager, authorId, workId, entry);
    await this.snapshotProfileColumns(manager, authorId, workId, entity);
  }

  /** 镜像 T04 ensureWorkRef：global 来源幂等写 knowledge_work_refs（structured >16KB 有界副本） */
  private async ensureWorkRef(
    manager: EntityManager,
    authorId: string,
    workId: string,
    entry: KnowledgeEntryEntity
  ): Promise<void> {
    if (entry.library_scope !== 'global') return;
    const refRepo = manager.getRepository(KnowledgeWorkRefEntity);
    const existing = await refRepo.findOneBy({ work_id: workId, entry_id: entry.id });
    if (existing) return;
    let snapshot: Record<string, unknown> | null = null;
    try {
      snapshot = JSON.parse(JSON.stringify(entry.structured).slice(0, 16_000)) as Record<string, unknown>;
    } catch {
      snapshot = null;
    }
    await refRepo.save(
      refRepo.create({
        id: randomUUID(),
        owner_id: authorId,
        work_id: workId,
        entry_id: entry.id,
        snapshot_title: entry.title,
        snapshot_excerpt: (entry.search_text ?? '').slice(0, 2000),
        snapshot_type: 'character',
        snapshot_structured: snapshot,
        snapshot_tags: [],
        added_by: authorId
      })
    );
  }

  /** 镜像 T04 snapshotProfileColumns：开关下把合并结果回写现有列作为快照（jsonb 整体赋值） */
  private async snapshotProfileColumns(
    manager: EntityManager,
    authorId: string,
    workId: string,
    entity: CharacterEntity
  ): Promise<void> {
    if (!(await this.profileLinkingEnabled(authorId, workId))) return;
    const aliases = await manager
      .getRepository(CharacterAliasEntity)
      .findBy({ character_id: entity.id });
    const resolved = await this.profileResolver.resolve(
      authorId,
      workId,
      [entity],
      new Map([[entity.id, aliases]]),
      manager
    );
    const resolution = resolved.get(entity.id);
    if (!resolution) return;
    const patch: Partial<Omit<CharacterEntity, 'profile_overrides'>> = {};
    for (const key of PROFILE_SNAPSHOT_COLUMNS) {
      const value = resolution.merged[key];
      if (value !== undefined) Object.assign(patch, { [key]: value });
    }
    if (Object.keys(patch).length > 0) {
      await manager.getRepository(CharacterEntity).update({ id: entity.id }, patch);
    }
  }

  private normalize(input: string | null | undefined): string {
    if (!input) return '';
    return input.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[\u2000-\u206F\uFEFF]/g, '');
  }
}
