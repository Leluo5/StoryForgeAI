// W25a F3 §2.10 一致性检查 —— 服务层（剧情强化设计-2.8至2.13 §四）。
// 口径（产品已确认）：
//   - 6 条规则全做，按规则分批灰度：检查请求可传 rules 子集，run 记录实际规则；
//   - 不设后端开关与 404 门禁（三开关另行确认）；
//   - ignored 计数写入 consistency_ignore_stats，按作品保留，不随 run 清理；
//   - run 保留最近 50 次 / 90 天，超限删除 run 与 findings（不删忽略计数）。
//
// W1–W4 遗留缺口契约口径方案 v1.0（2026-12-20 拍板）§二–§四：
//   - #1 角色称呼四条规则经共享纯函数执行，**默认不参与**（缺省仍 W25a 六条），
//     且受 env PLOT_CONSISTENCY_CHARACTER_RULES 开关（默认关）；
//   - #2 角色称呼命中带 paragraph_pid / offset / length，对象类规则为 null；
//   - #3 consistency_ignores 提供跨 run 抑制（findings 带 suppressed），三个端点在控制器层由
//     env PLOT_CONSISTENCY_IGNORES 门禁（默认关，关闭即回到 v1「只有计数」行为）。
import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Optional
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { EntityManager } from 'typeorm';
import type {
  ConsistencyCheckResponse,
  ConsistencyFinding,
  ConsistencyFindingPatchRequest,
  ConsistencyIgnore,
  ConsistencyIgnorePutRequest,
  ConsistencyIgnoreStat,
  ConsistencyRun
} from '@storyforge/contracts';
import {
  CONSISTENCY_CHARACTER_RULE_CODES,
  CONSISTENCY_DEFAULT_RULE_CODES,
  CONSISTENCY_RULE_SEVERITY,
  CONSISTENCY_RULE_VERSION,
  CONSISTENCY_RUN_MAX,
  CONSISTENCY_RUN_RETENTION_DAYS,
  consistencyCheckRequestSchema
} from '@storyforge/contracts';
import type { z } from 'zod';
import { collectTextBlocks, parseDocument, runCharacterRules } from '@storyforge/editor-schema';
import type { CharacterConsistencyRuleCode } from '@storyforge/editor-schema';
import { env } from '../config/env';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { WorkEntity } from '../database/work.entity';
import { VolumeEntity } from '../database/volume.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotLinkEntity } from '../database/plot-link.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { CharacterEntity } from '../database/character.entity';
import { CharacterAliasEntity } from '../database/character-alias.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { PlotForeshadowEntity } from '../database/plot-foreshadow.entity';
import { ConsistencyRunEntity } from '../database/consistency-run.entity';
import { ConsistencyFindingEntity } from '../database/consistency-finding.entity';
import { ConsistencyIgnoreStatEntity } from '../database/consistency-ignore-stat.entity';
import { ConsistencyIgnoreEntity } from '../database/consistency-ignore.entity';
import { AuditService } from '../revision/audit.service';
import { buildChapterOrder } from './chapter-order';
import {
  buildFingerprint,
  buildLocationFingerprint,
  findAnchorInvalid,
  findChapterEmpty,
  findForeshadowOverdue,
  findLinkCycle,
  findNodeWithoutAnchor,
  findRelationIntervalOverlap,
  type RuleCandidate
} from './consistency-rules';

const CHARACTER_RULE_CODES = new Set<string>(CONSISTENCY_CHARACTER_RULE_CODES);
const CHARACTER_RULE_MESSAGE = '角色称呼规则未开启';
const CHARACTER_RULE_CODE = 'CONSISTENCY_CHARACTER_RULES_DISABLED';

@Injectable()
export class ConsistencyService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Optional() @Inject(AuditService) private readonly audit?: AuditService,
    /** 批次 4：敏感开关运行态判定；缺省注入（单测直接 new）时回落 env 直读 */
    @Optional()
    @Inject(RuntimeFlagsService)
    private readonly runtimeFlags?: RuntimeFlagsService
  ) {}

  /**
   * 批次 4 敏感开关（PLOT_CONSISTENCY_IGNORES / PLOT_CONSISTENCY_CHARACTER_RULES）：
   * 有 RuntimeFlagsService 时走 `isEnabled(key, { authorId, workId })`（按作品灰度）；
   * `RUNTIME_FLAGS_ENABLED=false` 或未注入时等价 env 直读。
   */
  private async sensitiveFlagEnabled(
    flagKey: 'PLOT_CONSISTENCY_IGNORES' | 'PLOT_CONSISTENCY_CHARACTER_RULES',
    authorId: string | undefined,
    workId: string
  ): Promise<boolean> {
    if (!this.runtimeFlags) return env[flagKey] === true;
    return this.runtimeFlags.isEnabled(flagKey, { authorId, workId });
  }

  private async assertOwnedWork(workId: string, authorId: string): Promise<void> {
    const work = await this.dataSource.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('作品不存在');
  }

  private toRun(entity: ConsistencyRunEntity): ConsistencyRun {
    const summary = (entity.summary ?? {}) as {
      total?: number;
      by_rule?: Record<string, number>;
      duration_ms?: number;
    };
    return {
      id: entity.id,
      work_id: entity.work_id,
      scope: entity.scope as ConsistencyRun['scope'],
      rules: (entity.rules ?? []) as ConsistencyRun['rules'],
      rule_version: entity.rule_version,
      status: entity.status as ConsistencyRun['status'],
      summary: {
        total: summary.total ?? 0,
        by_rule: summary.by_rule ?? {},
        duration_ms: summary.duration_ms ?? 0
      },
      created_by: entity.created_by,
      created_at: entity.created_at.toISOString(),
      finished_at: entity.finished_at ? entity.finished_at.toISOString() : null
    };
  }

  private toFinding(entity: ConsistencyFindingEntity, ignoreCount: number, suppressed: boolean): ConsistencyFinding {
    const isWriteTab = entity.rule_code === 'chapter_empty' || CHARACTER_RULE_CODES.has(entity.rule_code);
    return {
      id: entity.id,
      run_id: entity.run_id,
      rule_code: entity.rule_code as ConsistencyFinding['rule_code'],
      severity: entity.severity as ConsistencyFinding['severity'],
      entity_type: entity.entity_type,
      entity_id: entity.entity_id,
      chapter_id: entity.chapter_id,
      paragraph_pid: entity.paragraph_pid ?? null,
      offset: entity.offset ?? null,
      length: entity.length ?? null,
      message: entity.message,
      suggestion: entity.suggestion,
      status: entity.status as ConsistencyFinding['status'],
      fingerprint: entity.fingerprint,
      ignore_count: ignoreCount,
      suppressed,
      created_at: entity.created_at.toISOString(),
      jump: {
        tab: isWriteTab ? 'write' : 'plot',
        chapter_id: entity.chapter_id,
        node_id: null
      }
    };
  }

  /** 忽略计数映射：按作品一次性读取 */
  private async loadIgnoreCounts(workId: string): Promise<Map<string, number>> {
    const rows = await this.dataSource.getRepository(ConsistencyIgnoreStatEntity).find({ where: { work_id: workId } });
    return new Map(rows.map((row) => [`${row.rule_code}:${row.fingerprint}`, row.ignore_count]));
  }

  /**
   * 跨 run 抑制集合：只取 status='ignored' 的指纹。
   * 读取时计算（不写 findings.status），历史 run 也能按当前忽略状态折叠，旧客户端语义不变。
   * env 关闭时返回空集，行为回到 v1「只有计数」。
   */
  private async loadSuppressedFingerprints(workId: string, authorId?: string): Promise<Set<string>> {
    if (!(await this.sensitiveFlagEnabled('PLOT_CONSISTENCY_IGNORES', authorId, workId))) return new Set();
    const rows = await this.dataSource.getRepository(ConsistencyIgnoreEntity).find({
      where: { work_id: workId, status: 'ignored' }
    });
    return new Set(rows.map((row) => row.fingerprint));
  }

  /** 启动一次检查；同步执行，单作品量级足够 */
  async check(
    workId: string,
    authorId: string,
    input: z.input<typeof consistencyCheckRequestSchema>
  ): Promise<ConsistencyCheckResponse> {
    await this.assertOwnedWork(workId, authorId);
    const scope = input.scope ?? 'work';
    // 缺省只跑 W25a 六条；角色称呼四条必须请求显式传 rules（旧客户端 z.enum 收不到新码）
    const rules = [...new Set(input.rules ?? [...CONSISTENCY_DEFAULT_RULE_CODES])];
    if (rules.some((rule) => CHARACTER_RULE_CODES.has(rule))
      && !(await this.sensitiveFlagEnabled('PLOT_CONSISTENCY_CHARACTER_RULES', authorId, workId))) {
      throw new BadRequestException({ code: CHARACTER_RULE_CODE, message: CHARACTER_RULE_MESSAGE });
    }
    const runRepository = this.dataSource.getRepository(ConsistencyRunEntity);
    const run = await runRepository.save(
      runRepository.create({
        id: crypto.randomUUID(),
        work_id: workId,
        scope,
        rules,
        rule_version: CONSISTENCY_RULE_VERSION,
        status: 'running',
        summary: {},
        created_by: authorId
      })
    );
    const startedAt = Date.now();
    try {
      const candidates = await this.collectCandidates(workId, rules);
      const scoped = scope === 'chapter' && input.chapter_id
        ? candidates.filter((candidate) => candidate.chapter_id === input.chapter_id)
        : candidates;

      await this.dataSource.transaction(async (manager) => {
        const findingRepository = manager.getRepository(ConsistencyFindingEntity);
        const seen = new Set<string>();
        const rows: ConsistencyFindingEntity[] = [];
        for (const candidate of scoped) {
          const fingerprint = candidate.fingerprint ?? buildFingerprint(
            candidate.rule_code,
            candidate.entity_type,
            candidate.entity_id ?? ''
          );
          const key = `${candidate.rule_code}:${fingerprint}`;
          if (seen.has(key)) continue;
          seen.add(key);
          rows.push(
            findingRepository.create({
              id: crypto.randomUUID(),
              run_id: run.id,
              work_id: workId,
              rule_code: candidate.rule_code,
              severity: CONSISTENCY_RULE_SEVERITY[candidate.rule_code as keyof typeof CONSISTENCY_RULE_SEVERITY] ?? 'P2',
              entity_type: candidate.entity_type,
              entity_id: candidate.entity_id,
              chapter_id: candidate.chapter_id,
              paragraph_pid: candidate.paragraph_pid ?? null,
              offset: candidate.offset ?? null,
              length: candidate.length ?? null,
              message: candidate.message,
              suggestion: candidate.suggestion,
              status: 'open',
              fingerprint
            })
          );
        }
        if (rows.length > 0) await findingRepository.save(rows);

        const byRule: Record<string, number> = {};
        for (const candidate of scoped) {
          byRule[candidate.rule_code] = (byRule[candidate.rule_code] ?? 0) + 1;
        }
        await manager.getRepository(ConsistencyRunEntity).update(
          { id: run.id },
          {
            status: 'succeeded',
            summary: { total: rows.length, by_rule: byRule, duration_ms: Date.now() - startedAt },
            finished_at: new Date()
          }
        );
        await this.cleanupRuns(manager, workId);
      });

      await this.audit?.record(
        authorId,
        'consistency_check',
        'consistency_run',
        run.id,
        { work_id: workId, run_id: run.id, rules, scope },
        workId
      );

      const savedRun = await runRepository.findOneByOrFail({ id: run.id });
      const findings = await this.dataSource.getRepository(ConsistencyFindingEntity).find({
        where: { run_id: run.id },
        order: { created_at: 'ASC' }
      });
      const counts = await this.loadIgnoreCounts(workId);
      const suppressed = await this.loadSuppressedFingerprints(workId, authorId);
      return {
        run: this.toRun(savedRun),
        findings: findings.map((finding) =>
          this.toFinding(
            finding,
            counts.get(`${finding.rule_code}:${finding.fingerprint}`) ?? 0,
            suppressed.has(finding.fingerprint)
          )
        )
      };
    } catch (error) {
      await runRepository.update({ id: run.id }, { status: 'failed', finished_at: new Date() });
      throw error instanceof Error && 'status' in error
        ? error
        : new InternalServerErrorException({
            code: 'CONSISTENCY_CHECK_FAILED',
            message: '一致性检查执行失败，未影响正文与剧情数据'
          });
    }
  }

  /** 按选中规则加载数据并执行（跳过的规则不加载任何表） */
  private async collectCandidates(workId: string, rules: string[]): Promise<RuleCandidate[]> {
    const selected = new Set(rules);
    const candidates: RuleCandidate[] = [];
    const manager = this.dataSource.manager;
    const characterRules = rules.filter((rule) => CHARACTER_RULE_CODES.has(rule));

    const needsChapters =
      selected.has('chapter_empty') || selected.has('foreshadow_overdue') || characterRules.length > 0;
    if (needsChapters) {
      const [volumes, chapters] = await Promise.all([
        manager.getRepository(VolumeEntity).find({ where: { work_id: workId } }),
        manager.getRepository(ChapterEntity).find({ where: { work_id: workId } })
      ]);
      const order = buildChapterOrder(volumes, chapters);
      if (selected.has('chapter_empty')) {
        candidates.push(...findChapterEmpty(chapters.map((chapter) => ({
          id: chapter.id,
          title: chapter.title,
          document: chapter.document
        }))));
      }
      if (selected.has('foreshadow_overdue')) {
        const foreshadows = await manager.getRepository(PlotForeshadowEntity).find({ where: { work_id: workId } });
        candidates.push(
          ...findForeshadowOverdue(
            foreshadows.map((foreshadow) => ({
              id: foreshadow.id,
              title: foreshadow.title,
              status: foreshadow.status,
              expected_payoff_chapter_id: foreshadow.expected_payoff_chapter_id
            })),
            order
          )
        );
      }
      // W1–W4 缺口 #1：角色称呼四条规则读正文 + 角色名/别名/状态，与 web 共用同一份纯函数
      if (characterRules.length > 0) {
        candidates.push(...await this.collectCharacterCandidates(workId, chapters, order, characterRules));
      }
    }

    if (selected.has('relation_interval_overlap')) {
      const relations = await manager.getRepository(CharacterRelationEntity).find({ where: { work_id: workId } });
      candidates.push(
        ...findRelationIntervalOverlap(
          relations.map((relation) => ({
            id: relation.id,
            source_id: relation.source_id,
            target_id: relation.target_id,
            type_id: relation.type_id,
            tag: relation.tag,
            valid_from_position: relation.valid_from_position,
            valid_to_position: relation.valid_to_position,
            valid_from_chapter_id: relation.valid_from_chapter_id
          }))
        )
      );
    }

    if (selected.has('anchor_invalid') || selected.has('node_without_anchor') || selected.has('link_cycle')) {
      const tree = await manager.getRepository(PlotTreeEntity).findOneBy({ work_id: workId });
      const nodes = tree
        ? await manager.getRepository(PlotNodeEntity).find({ where: { tree_id: tree.id } })
        : [];
      const nodeTitle = new Map(nodes.map((node) => [node.id, node.title]));
      const anchors = tree
        ? await manager.getRepository(PlotNodeTextAnchorEntity).find({ where: { work_id: workId } })
        : [];
      if (selected.has('anchor_invalid')) {
        candidates.push(
          ...findAnchorInvalid(
            anchors.map((anchor) => ({
              id: anchor.id,
              node_id: anchor.node_id,
              chapter_id: anchor.chapter_id,
              status: anchor.status,
              invalid_reason: anchor.invalid_reason
            })),
            nodeTitle
          )
        );
      }
      if (selected.has('node_without_anchor')) {
        candidates.push(
          ...findNodeWithoutAnchor(
            nodes.map((node) => ({ id: node.id, title: node.title })),
            anchors.map((anchor) => ({
              node_id: anchor.node_id,
              status: anchor.status,
              invalid_reason: anchor.invalid_reason
            }))
          )
        );
      }
      if (selected.has('link_cycle') && tree) {
        const links = await manager.getRepository(PlotLinkEntity).find({
          where: { tree_id: tree.id, type: 'linear' }
        });
        candidates.push(
          ...findLinkCycle(
            links.map((link) => ({ tree_id: link.tree_id, source_id: link.source_id, target_id: link.target_id })),
            nodeTitle
          )
        );
      }
    }

    return candidates;
  }

  /**
   * W1–W4 缺口 #1：角色称呼四条规则（读正文 + 角色 name/aliases/status）。
   * 与 web 共用 @storyforge/editor-schema 的 runCharacterRules，保证双端口径一致。
   * 单章文档损坏时跳过该章（不因单章坏数据让整次检查失败）；指纹按 rule+chapter+pid+match（去 offset）。
   */
  private async collectCharacterCandidates(
    workId: string,
    chapters: ChapterEntity[],
    order: Map<string, number>,
    rules: string[]
  ): Promise<RuleCandidate[]> {
    const manager = this.dataSource.manager;
    const characters = await manager.getRepository(CharacterEntity).find({
      where: { work_id: workId },
      order: { created_at: 'ASC' }
    });
    const aliases = characters.length > 0
      ? await manager.getRepository(CharacterAliasEntity).find({
          where: { work_id: workId },
          order: { created_at: 'ASC' }
        })
      : [];
    const aliasesById = new Map<string, string[]>();
    for (const alias of aliases) {
      const list = aliasesById.get(alias.character_id) ?? [];
      list.push(alias.alias);
      aliasesById.set(alias.character_id, list);
    }
    const terms = characters.map((character) => ({
      id: character.id,
      name: character.name,
      aliases: aliasesById.get(character.id) ?? [],
      status: character.status
    }));
    const ordered = [...chapters].sort(
      (left, right) => (order.get(left.id) ?? 0) - (order.get(right.id) ?? 0)
    );
    const candidates: RuleCandidate[] = [];
    for (const chapter of ordered) {
      let blocks;
      try {
        blocks = collectTextBlocks(parseDocument(chapter.document));
      } catch {
        continue;
      }
      const findings = runCharacterRules(blocks, terms, {
        rules: rules as CharacterConsistencyRuleCode[]
      });
      for (const finding of findings) {
        candidates.push({
          rule_code: finding.rule_code,
          entity_type: 'character',
          entity_id: finding.character_id,
          chapter_id: chapter.id,
          paragraph_pid: finding.paragraph_pid,
          offset: finding.offset,
          length: finding.length,
          fingerprint: buildLocationFingerprint(
            finding.rule_code,
            chapter.id,
            finding.paragraph_pid,
            finding.match
          ),
          message: finding.message,
          suggestion: finding.suggestion,
          jump: { tab: 'write', chapter_id: chapter.id, node_id: null }
        });
      }
    }
    return candidates;
  }

  /** run 保留最近 50 次 / 90 天；findings 随 run 级联删除，忽略计数保留 */
  private async cleanupRuns(manager: EntityManager, workId: string): Promise<void> {
    await manager.query(
      `DELETE FROM consistency_runs
        WHERE work_id = $1
          AND (
            created_at < now() - ($2 || ' days')::interval
            OR id NOT IN (
              SELECT id FROM consistency_runs WHERE work_id = $1 ORDER BY created_at DESC LIMIT $3
            )
          )`,
      [workId, String(CONSISTENCY_RUN_RETENTION_DAYS), CONSISTENCY_RUN_MAX]
    );
  }

  /** 历史检查（默认最近 20 次） */
  async listRuns(workId: string, authorId: string, limit = 20): Promise<ConsistencyRun[]> {
    await this.assertOwnedWork(workId, authorId);
    const rows = await this.dataSource.getRepository(ConsistencyRunEntity).find({
      where: { work_id: workId },
      order: { created_at: 'DESC' },
      take: limit
    });
    return rows.map((row) => this.toRun(row));
  }

  /** 某次检查的结果 */
  async listFindings(
    workId: string,
    authorId: string,
    runId: string,
    status?: 'open' | 'ignored' | 'fixed'
  ): Promise<ConsistencyFinding[]> {
    await this.assertOwnedWork(workId, authorId);
    const run = await this.dataSource.getRepository(ConsistencyRunEntity).findOneBy({ id: runId, work_id: workId });
    if (!run) throw new NotFoundException('检查记录不存在');
    const rows = await this.dataSource.getRepository(ConsistencyFindingEntity).find({
      where: status ? { run_id: runId, work_id: workId, status } : { run_id: runId, work_id: workId },
      order: { created_at: 'ASC' }
    });
    const counts = await this.loadIgnoreCounts(workId);
    const suppressed = await this.loadSuppressedFingerprints(workId, authorId);
    return rows.map((row) =>
      this.toFinding(
        row,
        counts.get(`${row.rule_code}:${row.fingerprint}`) ?? 0,
        suppressed.has(row.fingerprint)
      )
    );
  }

  /** 忽略 / 修复：忽略需原因并累计作品级计数；修复不累计 */
  async patchFinding(
    workId: string,
    authorId: string,
    findingId: string,
    input: ConsistencyFindingPatchRequest
  ): Promise<ConsistencyFinding> {
    const repository = this.dataSource.getRepository(ConsistencyFindingEntity);
    const finding = await repository.findOneBy({ id: findingId, work_id: workId });
    if (!finding) throw new NotFoundException('检查结果不存在');
    finding.status = input.status;
    await repository.save(finding);
    // 批次 4：开关只在写忽略状态与 suppressed 标记处生效，判定一次复用
    const ignoresEnabled = await this.sensitiveFlagEnabled('PLOT_CONSISTENCY_IGNORES', authorId, workId);

    let ignoreCount: number;
    if (input.status === 'ignored') {
      await this.dataSource.query(
        `INSERT INTO consistency_ignore_stats (work_id, rule_code, fingerprint, ignore_count, last_ignored_at)
         VALUES ($1, $2, $3, 1, now())
         ON CONFLICT (work_id, rule_code, fingerprint)
         DO UPDATE SET ignore_count = consistency_ignore_stats.ignore_count + 1, last_ignored_at = now()`,
        [workId, finding.rule_code, finding.fingerprint]
      );
      // #3：本次忽略同时落到跨 run 忽略状态，下一次检查同一指纹即被抑制
      if (ignoresEnabled) {
        await this.upsertIgnoreState(
          workId,
          authorId,
          finding.rule_code,
          finding.fingerprint,
          input.ignore_reason ?? '',
          'ignored'
        );
      }
      const stat = await this.dataSource
        .getRepository(ConsistencyIgnoreStatEntity)
        .findOneBy({ work_id: workId, rule_code: finding.rule_code, fingerprint: finding.fingerprint });
      ignoreCount = stat?.ignore_count ?? 1;
    } else {
      // 「已修复」等同解除抑制：保留记录但置 resolved（不删计数）
      if (ignoresEnabled) {
        await this.dataSource.query(
          `UPDATE consistency_ignores SET status = 'resolved', updated_by = $4, updated_at = now()
            WHERE work_id = $1 AND rule_code = $2 AND fingerprint = $3`,
          [workId, finding.rule_code, finding.fingerprint, authorId]
        );
      }
      const stat = await this.dataSource
        .getRepository(ConsistencyIgnoreStatEntity)
        .findOneBy({ work_id: workId, rule_code: finding.rule_code, fingerprint: finding.fingerprint });
      ignoreCount = stat?.ignore_count ?? 0;
    }

    await this.audit?.record(
      authorId,
      input.status === 'ignored' ? 'consistency_finding_ignored' : 'consistency_finding_fixed',
      'consistency_finding',
      finding.id,
      { work_id: workId, rule_code: finding.rule_code, reason: input.ignore_reason ?? '' },
      workId
    );
    const suppressed = ignoresEnabled && input.status === 'ignored';
    return this.toFinding(finding, ignoreCount, suppressed);
  }

  /** 作品级忽略统计（不随 run 清理） */
  async ignoreStats(workId: string, authorId: string): Promise<ConsistencyIgnoreStat[]> {
    await this.assertOwnedWork(workId, authorId);
    const rows = await this.dataSource.getRepository(ConsistencyIgnoreStatEntity).find({
      where: { work_id: workId },
      order: { ignore_count: 'DESC' },
      take: 100
    });
    return rows.map((row) => ({
      rule_code: row.rule_code as ConsistencyIgnoreStat['rule_code'],
      fingerprint: row.fingerprint,
      ignore_count: row.ignore_count,
      last_ignored_at: row.last_ignored_at.toISOString()
    }));
  }

  // ─────────────────── #3 忽略状态（PUT / DELETE / GET .../ignores） ───────────────────

  private toIgnore(entity: ConsistencyIgnoreEntity): ConsistencyIgnore {
    return {
      work_id: entity.work_id,
      rule_code: entity.rule_code as ConsistencyIgnore['rule_code'],
      fingerprint: entity.fingerprint,
      reason: entity.reason,
      status: entity.status as ConsistencyIgnore['status'],
      updated_by: entity.updated_by,
      created_at: entity.created_at.toISOString(),
      updated_at: entity.updated_at.toISOString()
    };
  }

  /** 按指纹幂等 upsert；状态与计数分离，重复上传不重复计数 */
  private async upsertIgnoreState(
    workId: string,
    authorId: string,
    ruleCode: string,
    fingerprint: string,
    reason: string,
    status: 'ignored' | 'resolved'
  ): Promise<ConsistencyIgnoreEntity> {
    const repository = this.dataSource.getRepository(ConsistencyIgnoreEntity);
    const existing = await repository.findOneBy({ work_id: workId, rule_code: ruleCode, fingerprint });
    if (!existing) {
      await repository.save(
        repository.create({
          work_id: workId,
          rule_code: ruleCode,
          fingerprint,
          reason,
          status,
          updated_by: authorId
        })
      );
      if (status === 'ignored') {
        // 首次进入忽略状态才补一次计数（DO NOTHING：PATCH 已计过则不重复）
        await this.dataSource.query(
          `INSERT INTO consistency_ignore_stats (work_id, rule_code, fingerprint, ignore_count, last_ignored_at)
           VALUES ($1, $2, $3, 1, now())
           ON CONFLICT (work_id, rule_code, fingerprint) DO NOTHING`,
          [workId, ruleCode, fingerprint]
        );
      }
      // 时间戳由数据库默认值生成，回读一次保证响应完整
      return repository.findOneByOrFail({ work_id: workId, rule_code: ruleCode, fingerprint });
    }
    existing.reason = reason;
    existing.status = status;
    existing.updated_by = authorId;
    existing.updated_at = new Date();
    return repository.save(existing);
  }

  /** 作品级忽略状态列表（含 resolved，供前端折叠与解除） */
  async listIgnores(workId: string, authorId: string): Promise<ConsistencyIgnore[]> {
    await this.assertOwnedWork(workId, authorId);
    const rows = await this.dataSource.getRepository(ConsistencyIgnoreEntity).find({
      where: { work_id: workId },
      order: { updated_at: 'DESC' },
      take: 500
    });
    return rows.map((row) => this.toIgnore(row));
  }

  /** 写入 / 更新忽略状态（ignored 抑制，resolved 解除但保留记录） */
  async putIgnore(
    workId: string,
    authorId: string,
    input: ConsistencyIgnorePutRequest
  ): Promise<ConsistencyIgnore> {
    await this.assertOwnedWork(workId, authorId);
    const entity = await this.upsertIgnoreState(
      workId,
      authorId,
      input.rule_code,
      input.fingerprint,
      input.reason,
      input.status
    );
    await this.audit?.record(
      authorId,
      input.status === 'ignored' ? 'consistency_ignore_upserted' : 'consistency_ignore_resolved',
      'consistency_ignore',
      // 忽略状态是复合主键（无单列 uuid），target_id 置空，指纹写进 detail
      null,
      { work_id: workId, rule_code: input.rule_code, fingerprint: input.fingerprint, reason: input.reason, status: input.status },
      workId
    );
    return this.toIgnore(entity);
  }

  /** 解除忽略（删除状态记录；计数保留） */
  async deleteIgnore(workId: string, authorId: string, fingerprint: string): Promise<boolean> {
    await this.assertOwnedWork(workId, authorId);
    // 复合主键不能用 repository.delete(部分主键对象)：TypeORM 会拼成实体主键串，
    // 这里显式走 QueryBuilder 只按 work_id + fingerprint 删除（指纹已含规则码）。
    const result = await this.dataSource
      .createQueryBuilder()
      .delete()
      .from(ConsistencyIgnoreEntity)
      .where('work_id = :workId AND fingerprint = :fingerprint', { workId, fingerprint })
      .execute();
    const removed = result.affected ?? 0;
    if (removed > 0) {
      await this.audit?.record(
        authorId,
        'consistency_ignore_removed',
        'consistency_ignore',
        null,
        { work_id: workId, fingerprint },
        workId
      );
    }
    return removed > 0;
  }
}
