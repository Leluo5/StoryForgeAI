// W25a F3 §2.10 一致性检查 —— 服务层（剧情强化设计-2.8至2.13 §四）。
// 口径（产品已确认）：
//   - 6 条规则全做，按规则分批灰度：检查请求可传 rules 子集，run 记录实际规则；
//   - 不设后端开关与 404 门禁（三开关另行确认）；
//   - ignored 计数写入 consistency_ignore_stats，按作品保留，不随 run 清理；
//   - run 保留最近 50 次 / 90 天，超限删除 run 与 findings（不删忽略计数）。
import {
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
  ConsistencyIgnoreStat,
  ConsistencyRun
} from '@storyforge/contracts';
import {
  CONSISTENCY_RULE_CODES,
  CONSISTENCY_RULE_SEVERITY,
  CONSISTENCY_RULE_VERSION,
  CONSISTENCY_RUN_MAX,
  CONSISTENCY_RUN_RETENTION_DAYS,
  consistencyCheckRequestSchema
} from '@storyforge/contracts';
import type { z } from 'zod';
import { WorkEntity } from '../database/work.entity';
import { VolumeEntity } from '../database/volume.entity';
import { ChapterEntity } from '../database/chapter.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotLinkEntity } from '../database/plot-link.entity';
import { PlotNodeTextAnchorEntity } from '../database/plot-node-text-anchor.entity';
import { CharacterRelationEntity } from '../database/character-relation.entity';
import { PlotForeshadowEntity } from '../database/plot-foreshadow.entity';
import { ConsistencyRunEntity } from '../database/consistency-run.entity';
import { ConsistencyFindingEntity } from '../database/consistency-finding.entity';
import { ConsistencyIgnoreStatEntity } from '../database/consistency-ignore-stat.entity';
import { AuditService } from '../revision/audit.service';
import { buildChapterOrder } from './chapter-order';
import {
  buildFingerprint,
  findAnchorInvalid,
  findChapterEmpty,
  findForeshadowOverdue,
  findLinkCycle,
  findNodeWithoutAnchor,
  findRelationIntervalOverlap,
  type RuleCandidate
} from './consistency-rules';

@Injectable()
export class ConsistencyService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Optional() @Inject(AuditService) private readonly audit?: AuditService
  ) {}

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

  private toFinding(entity: ConsistencyFindingEntity, ignoreCount: number): ConsistencyFinding {
    return {
      id: entity.id,
      run_id: entity.run_id,
      rule_code: entity.rule_code as ConsistencyFinding['rule_code'],
      severity: entity.severity as ConsistencyFinding['severity'],
      entity_type: entity.entity_type,
      entity_id: entity.entity_id,
      chapter_id: entity.chapter_id,
      message: entity.message,
      suggestion: entity.suggestion,
      status: entity.status as ConsistencyFinding['status'],
      fingerprint: entity.fingerprint,
      ignore_count: ignoreCount,
      created_at: entity.created_at.toISOString(),
      jump: {
        tab: entity.rule_code === 'chapter_empty' ? 'write' : 'plot',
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

  /** 启动一次检查；同步执行，单作品量级足够 */
  async check(
    workId: string,
    authorId: string,
    input: z.input<typeof consistencyCheckRequestSchema>
  ): Promise<ConsistencyCheckResponse> {
    await this.assertOwnedWork(workId, authorId);
    const scope = input.scope ?? 'work';
    const rules = [...new Set(input.rules ?? [...CONSISTENCY_RULE_CODES])];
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
          const fingerprint = buildFingerprint(
            candidate.rule_code,
            candidate.entity_type,
            candidate.entity_id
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
      return {
        run: this.toRun(savedRun),
        findings: findings.map((finding) =>
          this.toFinding(finding, counts.get(`${finding.rule_code}:${finding.fingerprint}`) ?? 0)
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

    const needsChapters =
      selected.has('chapter_empty') || selected.has('foreshadow_overdue');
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
    return rows.map((row) => this.toFinding(row, counts.get(`${row.rule_code}:${row.fingerprint}`) ?? 0));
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

    let ignoreCount: number;
    if (input.status === 'ignored') {
      await this.dataSource.query(
        `INSERT INTO consistency_ignore_stats (work_id, rule_code, fingerprint, ignore_count, last_ignored_at)
         VALUES ($1, $2, $3, 1, now())
         ON CONFLICT (work_id, rule_code, fingerprint)
         DO UPDATE SET ignore_count = consistency_ignore_stats.ignore_count + 1, last_ignored_at = now()`,
        [workId, finding.rule_code, finding.fingerprint]
      );
      const stat = await this.dataSource
        .getRepository(ConsistencyIgnoreStatEntity)
        .findOneBy({ work_id: workId, rule_code: finding.rule_code, fingerprint: finding.fingerprint });
      ignoreCount = stat?.ignore_count ?? 1;
    } else {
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
    return this.toFinding(finding, ignoreCount);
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
}
