import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import type { AdoptPlotForkRequest, PlotDeriveFork } from '@storyforge/contracts';
import {
  PLOT_FORK_LABELS,
  PLOT_FORK_MAX_PER_SESSION,
  PLOT_FORK_MAX_PER_STEP
} from '@storyforge/contracts';
import { AiTaskEntity } from '../database/ai-task.entity';
import { AiTaskEventEntity } from '../database/ai-task-event.entity';
import { DerivationSessionEntity } from '../database/derivation-session.entity';
import { DerivationStepEntity } from '../database/derivation-step.entity';
import { PlotBranchEntity } from '../database/plot-branch.entity';
import { PlotDeriveForkEntity } from '../database/plot-derive-fork.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from '../revision/audit.service';
import { AgentService } from '../agent/agent.service';
import { AI_TASK_QUEUE, type AiTaskQueuePort } from '../ai/ai-task.service';
import { AiTaskEventBus, AI_TASK_EVENT_BUS } from '../ai/ai-task.sse';
import { PLOT_DERIVATION_TOOL } from './plot-derivation.service';
import { appendDraftNodes } from './plot-node-writer';
import { PlotVersionService } from './plot-version.service';

export const PLOT_DERIVE_FORK_DISABLED = 'PLOT_DERIVE_FORK_DISABLED';

export interface CreatePlotForksInput {
  parent_step_id: string;
  count: number;
  labels?: string[] | undefined;
}

export type AdoptPlotForkInput = AdoptPlotForkRequest;
function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function mapFork(fork: PlotDeriveForkEntity): PlotDeriveFork {
  return {
    id: fork.id,
    session_id: fork.session_id,
    parent_step_id: fork.parent_step_id,
    fork_index: fork.fork_index,
    fork_label: fork.fork_label,
    status: fork.status as PlotDeriveFork['status'],
    result_content: fork.result_content,
    result_event: fork.result_event as PlotDeriveFork['result_event'],
    result_new_characters: (fork.result_new_characters ?? []) as PlotDeriveFork['result_new_characters'],
    result_branches: (fork.result_branches ?? []) as PlotDeriveFork['result_branches'],
    result_task_id: fork.result_task_id,
    last_error: fork.last_error,
    adopted_node_id: fork.adopted_node_id,
    adopted_branch_id: fork.adopted_branch_id,
    adopted_at: fork.adopted_at ? fork.adopted_at.toISOString() : null,
    created_at: fork.created_at.toISOString(),
    updated_at: fork.updated_at.toISOString()
  };
}

/**
 * W17 分叉推衍（剧情强化设计 §2）：暂停步骤上开 2–3 条分叉并行生成，可独立续推、并排比较、采纳一条。
 * 约束：每步 ≤3、单会话累计 ≤12（超限 409）；只在暂停点分叉；未采纳分叉保留只读记录。
 * 生成复用 plot_derivation 任务（不新增任务类型），结果快照落在分叉行，不进正文修订集。
 */
@Injectable()
export class PlotForkService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AgentService) private readonly agents: AgentService,
    @Inject(AI_TASK_QUEUE) private readonly queue: AiTaskQueuePort,
    @Inject(AI_TASK_EVENT_BUS) private readonly eventBus: AiTaskEventBus,
    @Optional() @Inject(PlotVersionService) private readonly versions?: PlotVersionService
  ) {}

  /** 创建 2–3 条分叉：同一父步骤序号唯一，全部入队并行生成 */
  async createForks(
    authorId: string,
    workId: string,
    sessionId: string,
    input: CreatePlotForksInput
  ): Promise<{ forks: PlotDeriveFork[] }> {
    const result = await this.dataSource.transaction(async (manager) => {
      const session = await this.assertOwnedSession(manager, authorId, workId, sessionId, true);
      // 只在暂停点分叉：生成中不允许，未开始/已结束没有可承接的步骤
      if (session.status === 'running') {
        throw new ConflictException({ message: 'Session is running', details: { code: 'PLOT_SESSION_RUNNING' } });
      }
      if (session.status !== 'paused') {
        throw new ConflictException({ message: 'Session is not paused', details: { code: 'PLOT_FORK_NOT_PAUSED' } });
      }

      const stepRepository = manager.getRepository(DerivationStepEntity);
      const parent = await stepRepository.findOneBy({ id: input.parent_step_id, session_id: session.id });
      if (!parent) throw new NotFoundException('Derivation step not found');
      const latest = await stepRepository.findOne({
        where: { session_id: session.id },
        order: { step_no: 'DESC' }
      });
      if (latest?.id !== parent.id) {
        throw new ConflictException({ message: 'Forks only branch at the latest step', details: { code: 'PLOT_FORK_NOT_AT_PAUSE' } });
      }

      const forkRepository = manager.getRepository(PlotDeriveForkEntity);
      const existingForStep = await forkRepository.count({ where: { parent_step_id: parent.id } });
      if (existingForStep + input.count > PLOT_FORK_MAX_PER_STEP) {
        throw new ConflictException({
          message: 'Too many forks for this step',
          details: { code: 'PLOT_FORK_STEP_LIMIT', limit: PLOT_FORK_MAX_PER_STEP, existing: existingForStep }
        });
      }
      const existingForSession = await forkRepository.count({ where: { session_id: session.id } });
      if (existingForSession + input.count > PLOT_FORK_MAX_PER_SESSION) {
        throw new ConflictException({
          message: 'Too many forks for this session',
          details: { code: 'PLOT_FORK_SESSION_LIMIT', limit: PLOT_FORK_MAX_PER_SESSION, existing: existingForSession }
        });
      }

      // 工具被禁用 → 409；缺失 → 404（与线性推衍同口径）
      const { agentId } = await this.agents.resolveToolForTask(PLOT_DERIVATION_TOOL);
      const history = await this.loadHistory(manager, session.id, parent.step_no);

      const forks: PlotDeriveForkEntity[] = [];
      const taskIds: string[] = [];
      for (let index = 1; index <= input.count; index += 1) {
        const forkId = randomUUID();
        const task = await this.createForkTask(manager, {
          authorId,
          workId,
          session,
          parent,
          forkId,
          stepNo: parent.step_no + 1,
          history,
          agentId
        });
        const label = input.labels?.[index - 1] ?? PLOT_FORK_LABELS[index - 1] ?? `分叉 ${index}`;
        const fork = await forkRepository.save(
          forkRepository.create({
            id: forkId,
            session_id: session.id,
            parent_step_id: parent.id,
            fork_index: index,
            fork_label: label,
            status: 'running',
            result_content: null,
            result_event: null,
            result_new_characters: [],
            result_branches: [],
            result_task_id: task.id,
            last_error: null,
            adopted_node_id: null,
            adopted_branch_id: null,
            adopted_at: null,
            created_by: authorId
          })
        );
        await this.audit.record(authorId, 'plot_fork_create', 'plot_fork', fork.id, {
          session_id: session.id,
          parent_step_id: parent.id,
          fork_index: index,
          task_id: task.id
        }, workId);
        forks.push(fork);
        taskIds.push(task.id);
      }
      return { forks, taskIds };
    });

    for (const taskId of result.taskIds) {
      await this.queue.enqueue(taskId).catch(() => undefined);
    }
    return { forks: result.forks.map(mapFork) };
  }

  /** 续推单个分叉：只重建这一条，不影响其他分叉；已采纳/丢弃不可续推 */
  async continueFork(
    authorId: string,
    workId: string,
    forkId: string
  ): Promise<{ fork: PlotDeriveFork }> {
    const result = await this.dataSource.transaction(async (manager) => {
      const located = await manager.getRepository(PlotDeriveForkEntity).findOneBy({ id: forkId });
      if (!located) throw new NotFoundException('Plot fork not found');
      const session = await this.assertOwnedSession(manager, authorId, workId, located.session_id, true);
      const fork = await this.lockFork(manager, forkId, session.id);

      if (fork.status === 'adopted') {
        throw new ConflictException({ message: 'Fork already adopted', details: { code: 'PLOT_FORK_ADOPTED' } });
      }
      if (fork.status === 'discarded') {
        throw new ConflictException({ message: 'Fork discarded', details: { code: 'PLOT_FORK_DISCARDED' } });
      }
      if (fork.status === 'running') {
        throw new ConflictException({ message: 'Fork is generating', details: { code: 'PLOT_FORK_RUNNING' } });
      }

      const parent = await manager.getRepository(DerivationStepEntity)
        .findOneBy({ id: fork.parent_step_id, session_id: session.id });
      if (!parent) {
        throw new ConflictException({ message: 'Parent step missing', details: { code: 'PLOT_FORK_PARENT_MISSING' } });
      }

      const { agentId } = await this.agents.resolveToolForTask(PLOT_DERIVATION_TOOL);
      const history = await this.loadHistory(manager, session.id, parent.step_no);
      if (fork.result_content) history.push(clip(fork.result_content, 200));

      const task = await this.createForkTask(manager, {
        authorId,
        workId,
        session,
        parent,
        forkId: fork.id,
        stepNo: parent.step_no + 1,
        history,
        agentId
      });

      fork.status = 'running';
      fork.result_task_id = task.id;
      fork.last_error = null;
      await manager.getRepository(PlotDeriveForkEntity).save(fork);

      await this.audit.record(authorId, 'plot_fork_continue', 'plot_fork', fork.id, {
        session_id: session.id,
        task_id: task.id
      }, workId);
      return { fork, taskId: task.id };
    });

    await this.queue.enqueue(result.taskId).catch(() => undefined);
    return { fork: mapFork(result.fork) };
  }

  /** 丢弃未采纳分叉：只置只读状态，不写主树；已采纳的拒绝丢弃 */
  async discardFork(
    authorId: string,
    workId: string,
    forkId: string
  ): Promise<{ fork: PlotDeriveFork }> {
    return this.dataSource.transaction(async (manager) => {
      const located = await manager.getRepository(PlotDeriveForkEntity).findOneBy({ id: forkId });
      if (!located) throw new NotFoundException('Plot fork not found');
      const session = await this.assertOwnedSession(manager, authorId, workId, located.session_id, true);
      const fork = await this.lockFork(manager, forkId, session.id);
      if (fork.status === 'adopted') {
        throw new ConflictException({ message: 'Fork already adopted', details: { code: 'PLOT_FORK_ADOPTED' } });
      }
      if (fork.status !== 'discarded') {
        fork.status = 'discarded';
        await manager.getRepository(PlotDeriveForkEntity).save(fork);
        await this.audit.record(authorId, 'plot_fork_discard', 'plot_fork', fork.id, {
          session_id: session.id
        }, workId);
      }
      return { fork: mapFork(fork) };
    });
  }

  /** 并排比较：按父步骤与分叉序号返回会话下全部分叉（含未采纳只读记录） */
  async compareForks(
    authorId: string,
    workId: string,
    sessionId: string
  ): Promise<{ session_id: string; forks: PlotDeriveFork[] }> {
    return this.dataSource.transaction(async (manager) => {
      const session = await this.assertOwnedSession(manager, authorId, workId, sessionId);
      const forks = await manager.getRepository(PlotDeriveForkEntity).find({
        where: { session_id: session.id },
        order: { created_at: 'ASC', fork_index: 'ASC' }
      });
      return { session_id: session.id, forks: forks.map(mapFork) };
    });
  }

  /**
   * 采纳一条分叉：回写主树（默认）或落到 M3c-4 剧情分支，只增加一条路径并推进版本、存版、审计。
   * 重复采纳幂等返回已写节点；未 ready 的分叉拒绝。
   */
  async adoptFork(
    authorId: string,
    workId: string,
    forkId: string,
    input: AdoptPlotForkInput
  ): Promise<{ fork: PlotDeriveFork; node_ids: string[]; version: number }> {
    return this.dataSource.transaction(async (manager) => {
      const located = await manager.getRepository(PlotDeriveForkEntity).findOneBy({ id: forkId });
      if (!located) throw new NotFoundException('Plot fork not found');
      const session = await this.assertOwnedSession(manager, authorId, workId, located.session_id, true);

      // 锁顺序：会话 → 树 → 分叉，与其他剧情写路径一致
      const tree = await manager.getRepository(PlotTreeEntity).createQueryBuilder('tree')
        .setLock('pessimistic_write')
        .where('tree.id = :treeId', { treeId: session.tree_id })
        .andWhere('tree.work_id = :workId', { workId })
        .getOne();
      if (!tree) throw new ConflictException({ message: 'Plot tree missing', details: { code: 'PLOT_TREE_MISSING' } });
      const fork = await this.lockFork(manager, forkId, session.id);

      if (fork.status === 'adopted') {
        return {
          fork: mapFork(fork),
          node_ids: fork.adopted_node_id ? [fork.adopted_node_id] : [],
          version: tree.version
        };
      }
      if (fork.status !== 'ready' || !fork.result_content) {
        throw new ConflictException({ message: 'Fork has no result', details: { code: 'PLOT_FORK_NOT_READY' } });
      }
      if (input.expected_version !== undefined && input.expected_version !== tree.version) {
        throw new ConflictException({ code: 'PLOT_VERSION_CONFLICT', current_version: tree.version });
      }

      const nodeRepository = manager.getRepository(PlotNodeEntity);
      let start: PlotNodeEntity | null;
      let branchId: string | null = null;
      let placement = input.placement;

      if (input.target === 'branch') {
        const branch = input.branch_id
          ? await manager.getRepository(PlotBranchEntity).findOneBy({ id: input.branch_id, tree_id: tree.id })
          : null;
        if (!branch) throw new NotFoundException('Plot branch not found');
        start = await nodeRepository.findOneBy({ id: branch.parent_node_id, tree_id: tree.id });
        if (!start) {
          throw new ConflictException({ message: 'Branch mount node missing', details: { code: 'PLOT_BRANCH_MOUNT_MISSING' } });
        }
        branchId = branch.id;
        // 分支内只能向挂载节点之下追加
        placement = 'child';
      } else {
        start = await nodeRepository.findOneBy({
          id: input.start_node_id ?? session.start_node_id,
          tree_id: tree.id
        });
        if (!start) {
          throw new ConflictException({ message: 'Start node missing', details: { code: 'PLOT_START_NODE_MISSING' } });
        }
      }

      const event = fork.result_event as { title?: string } | null;
      const title = input.title ?? event?.title ?? fork.fork_label;
      const created = await appendDraftNodes(
        manager,
        tree,
        start,
        {
          nodes: [
            {
              title: clip(title, 120),
              summary: event?.title ?? null,
              content: fork.result_content,
              parent_index: null
            }
          ]
        },
        { placement, branch_id: branchId, origin: 'derivation' }
      );

      fork.status = 'adopted';
      fork.adopted_node_id = created[0]!.id;
      fork.adopted_branch_id = branchId;
      fork.adopted_at = new Date();
      await manager.getRepository(PlotDeriveForkEntity).save(fork);

      tree.version += 1;
      await manager.getRepository(PlotTreeEntity).update(
        { id: tree.id },
        { version: tree.version, updated_at: new Date() }
      );
      if (this.versions) {
        await this.versions.recordVersion(manager, tree, authorId, {
          change_type: 'auto',
          note: '分叉采纳'
        });
      }

      await this.audit.record(authorId, 'plot_fork_adopt', 'plot_fork', fork.id, {
        session_id: session.id,
        target: input.target,
        branch_id: branchId,
        node_ids: created.map((node) => node.id),
        version: tree.version
      }, workId);

      return { fork: mapFork(fork), node_ids: created.map((node) => node.id), version: tree.version };
    });
  }

  // ── 内部工具 ──

  /** 最近 5 步推衍历史（升序），作为分叉生成的承接上下文 */
  private async loadHistory(manager: EntityManager, sessionId: string, parentStepNo: number): Promise<string[]> {
    const steps = await manager.getRepository(DerivationStepEntity).createQueryBuilder('step')
      .where('step.session_id = :sessionId', { sessionId })
      .andWhere('step.step_no <= :stepNo', { stepNo: parentStepNo })
      .orderBy('step.step_no', 'DESC')
      .take(5)
      .getMany();
    return steps.reverse().map((step) => clip(step.content, 200));
  }

  private async createForkTask(
    manager: EntityManager,
    input: {
      authorId: string;
      workId: string;
      session: DerivationSessionEntity;
      parent: DerivationStepEntity;
      forkId: string;
      stepNo: number;
      history: string[];
      agentId: string | null;
    }
  ): Promise<AiTaskEntity> {
    const repository = manager.getRepository(AiTaskEntity);
    const task = await repository.save(
      repository.create({
        id: randomUUID(),
        idempotency_key: `plot-fork-${input.forkId}-${randomUUID().slice(0, 8)}`,
        work_id: input.workId,
        chapter_id: null,
        scope: 'plot',
        tool: PLOT_DERIVATION_TOOL,
        agent_id: input.agentId,
        input_summary: {
          session_id: input.session.id,
          step_no: input.stepNo,
          parent_step_id: input.parent.id,
          fork_id: input.forkId,
          tree_id: input.session.tree_id,
          start_node_id: input.session.start_node_id,
          place: input.session.place,
          time_node: input.session.time_node,
          random_enabled: input.session.random_enabled,
          random_character_enabled: input.session.random_character_enabled,
          history: input.history
        },
        base_version: 0,
        status: 'queued',
        event_seq: 0,
        result_revision_set_id: null,
        error: null,
        attempts: 0,
        created_by: input.authorId
      })
    );
    await this.appendQueuedEvent(manager, task, input.forkId);
    return task;
  }

  private async appendQueuedEvent(manager: EntityManager, task: AiTaskEntity, forkId: string): Promise<void> {
    const seq = task.event_seq + 1;
    const repository = manager.getRepository(AiTaskEventEntity);
    const event = await manager.save(
      repository.create({
        id: randomUUID(),
        task_id: task.id,
        event_seq: seq,
        type: 'queued',
        payload: { tool: task.tool, fork_id: forkId }
      })
    );
    task.event_seq = seq;
    await manager.save(task);
    this.eventBus.publish(task.id, {
      id: event.id,
      task_id: task.id,
      event_seq: seq,
      type: 'queued',
      payload: { tool: task.tool, fork_id: forkId },
      created_at: event.created_at.toISOString()
    });
  }

  private async lockFork(
    manager: EntityManager,
    forkId: string,
    sessionId: string
  ): Promise<PlotDeriveForkEntity> {
    const fork = await manager.getRepository(PlotDeriveForkEntity).createQueryBuilder('fork')
      .setLock('pessimistic_write')
      .where('fork.id = :forkId', { forkId })
      .andWhere('fork.session_id = :sessionId', { sessionId })
      .getOne();
    if (!fork) throw new NotFoundException('Plot fork not found');
    return fork;
  }

  private async assertOwnedSession(
    manager: EntityManager,
    authorId: string,
    workId: string,
    sessionId: string,
    lock = false
  ): Promise<DerivationSessionEntity> {
    const work = await manager.getRepository(WorkEntity).findOneBy({ id: workId, author_id: authorId });
    if (!work) throw new NotFoundException('Work not found');
    const qb = manager.getRepository(DerivationSessionEntity).createQueryBuilder('session')
      .where('session.id = :sessionId', { sessionId })
      .andWhere('session.work_id = :workId', { workId });
    if (lock) qb.setLock('pessimistic_write');
    const session = await qb.getOne();
    if (!session) throw new NotFoundException('Derivation session not found');
    return session;
  }
}
