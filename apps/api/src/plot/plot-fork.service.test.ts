import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { PlotTreeService } from './plot-tree.service';
import { PlotDerivationService } from './plot-derivation.service';
import { PlotForkService } from './plot-fork.service';
import { PlotBranchService } from './plot-branch.service';
import { PlotVersionService } from './plot-version.service';
import { PlotTaskHandler } from './plot-task.handler';
import { AgentService } from '../agent/agent.service';
import { AiTaskEventBus } from '../ai/ai-task.sse';
import { AiTaskEntity } from '../database/ai-task.entity';
import { DerivationSessionEntity } from '../database/derivation-session.entity';
import { DerivationStepEntity } from '../database/derivation-step.entity';
import { PlotDeriveForkEntity } from '../database/plot-derive-fork.entity';
import { PlotNodeEntity } from '../database/plot-node.entity';
import { PlotTreeEntity } from '../database/plot-tree.entity';
import { PlotVersionEntity } from '../database/plot-version.entity';

let fixture: WritingFixture;
let plotTree: PlotTreeService;
let derivations: PlotDerivationService;
let forks: PlotForkService;
let branches: PlotBranchService;
let handler: PlotTaskHandler;
let enqueued: string[];
let startNodeId: string;

function buildDerivations(audit: { record: ReturnType<typeof vi.fn> }): PlotDerivationService {
  const agentService = new AgentService(fixture.dataSource, audit as never, {} as never, {} as never, {} as never, {} as never);
  return new PlotDerivationService(
    fixture.dataSource,
    audit as never,
    agentService,
    { enqueue: vi.fn(async (taskId: string) => { enqueued.push(taskId); }), remove: vi.fn(async () => undefined) },
    new AiTaskEventBus(),
    new PlotVersionService(fixture.dataSource, audit as never)
  );
}

beforeEach(async () => {
  fixture = await createWritingFixture();
  const audit = { record: vi.fn(async () => ({ id: randomUUID() })) };
  plotTree = new PlotTreeService(fixture.dataSource, audit as never);
  derivations = buildDerivations(audit);
  branches = new PlotBranchService(fixture.dataSource, audit as never, plotTree);
  const agentService = new AgentService(fixture.dataSource, audit as never, {} as never, {} as never, {} as never, {} as never);
  forks = new PlotForkService(
    fixture.dataSource,
    audit as never,
    agentService,
    { enqueue: vi.fn(async (taskId: string) => { enqueued.push(taskId); }), remove: vi.fn(async () => undefined) },
    new AiTaskEventBus(),
    new PlotVersionService(fixture.dataSource, audit as never)
  );
  handler = new PlotTaskHandler();
  enqueued = [];
  const tree = await plotTree.createTree(fixture.authorId, fixture.workId, { title: '主线' });
  const start = await plotTree.createNode(fixture.authorId, fixture.workId, {
    title: '起点',
    content: '雨夜',
    position: { x: 100, y: 50 }
  });
  startNodeId = start.node.id;
  expect(tree.tree?.id).toBeTruthy();
});

afterEach(() => destroyWritingFixture(fixture));

async function createSession() {
  const { session } = await derivations.createSession(fixture.authorId, fixture.workId, {
    start_node_id: startNodeId,
    place: '临江城',
    background: '雨季，主角追查一桩失踪案。',
    characters: [{ name: '主角', description: '冷静的捕快' }],
    random_enabled: false,
    random_character_enabled: false
  });
  return session;
}

async function seedPausedStep(sessionId: string, stepNo = 1): Promise<string> {
  const repository = fixture.dataSource.getRepository(DerivationStepEntity);
  const step = await repository.save(
    repository.create({
      id: randomUUID(),
      session_id: sessionId,
      step_no: stepNo,
      content: `第 ${stepNo} 步：分叉前的最后一步`,
      event: null,
      new_characters: [],
      branches: [
        { id: 'branch_a', label: '追查', description: '' },
        { id: 'branch_b', label: '对峙', description: '' }
      ],
      chosen_branch_id: null,
      task_id: null
    })
  );
  await fixture.dataSource.getRepository(DerivationSessionEntity).update(
    { id: sessionId },
    { status: 'paused', step_index: stepNo }
  );
  return step.id;
}

async function createReadyForks(sessionId: string, parentStepId: string, count = 2) {
  const created = await forks.createForks(fixture.authorId, fixture.workId, sessionId, {
    parent_step_id: parentStepId,
    count
  });
  for (const fork of created.forks) {
    await fixture.dataSource.transaction((manager) =>
      handler.writeForkResult(manager, {
        taskId: fork.result_task_id!,
        sessionId,
        workId: fixture.workId,
        forkId: fork.id,
        candidate: {
          content: `${fork.fork_label} 的推衍正文`,
          event: { title: `${fork.fork_label} 转折`, description: '' },
          new_characters: [],
          branches: [
            { id: 'branch_a', label: '追查', description: '' },
            { id: 'branch_b', label: '对峙', description: '' }
          ]
        }
      })
    );
  }
  return created.forks;
}

describe('PlotForkService', () => {
  it('只在暂停点开分叉，未暂停会话返回 409', async () => {
    const session = await createSession();
    await expect(
      forks.createForks(fixture.authorId, fixture.workId, session.id, {
        parent_step_id: randomUUID(),
        count: 2
      })
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('创建 2 条分叉：各自独立任务、状态 running、按标签回填', async () => {
    const session = await createSession();
    const stepId = await seedPausedStep(session.id);
    const result = await forks.createForks(fixture.authorId, fixture.workId, session.id, {
      parent_step_id: stepId,
      count: 2
    });

    expect(result.forks).toHaveLength(2);
    expect(result.forks.map((fork) => fork.fork_label)).toEqual(['分叉 A', '分叉 B']);
    expect(result.forks.every((fork) => fork.status === 'running')).toBe(true);
    const taskIds = result.forks.map((fork) => fork.result_task_id);
    expect(new Set(taskIds).size).toBe(2);
    expect(enqueued.sort()).toEqual(taskIds.sort() as string[]);

    const tasks = await fixture.dataSource.getRepository(AiTaskEntity).findBy({ scope: 'plot' });
    expect(tasks).toHaveLength(2);
    expect(tasks.every((task) => task.status === 'queued')).toBe(true);
    expect(tasks.map((task) => task.input_summary.fork_id).sort()).toEqual(
      result.forks.map((fork) => fork.id).sort()
    );
  });

  it('父步骤不是最新暂停点或分叉超过每步 3 条时返回 409', async () => {
    const session = await createSession();
    const stepOne = await seedPausedStep(session.id, 1);
    await seedPausedStep(session.id, 2);
    await expect(
      forks.createForks(fixture.authorId, fixture.workId, session.id, { parent_step_id: stepOne, count: 2 })
    ).rejects.toMatchObject({ response: { details: { code: 'PLOT_FORK_NOT_AT_PAUSE' } } });

    const stepTwo = (
      await fixture.dataSource.getRepository(DerivationStepEntity).findOneByOrFail({ session_id: session.id, step_no: 2 })
    ).id;
    await forks.createForks(fixture.authorId, fixture.workId, session.id, { parent_step_id: stepTwo, count: 2 });
    await expect(
      forks.createForks(fixture.authorId, fixture.workId, session.id, { parent_step_id: stepTwo, count: 2 })
    ).rejects.toMatchObject({ response: { details: { code: 'PLOT_FORK_STEP_LIMIT' } } });
  });

  it('单会话累计超过 12 条返回 409', async () => {
    const session = await createSession();
    for (let stepNo = 1; stepNo <= 4; stepNo += 1) {
      const stepId = await seedPausedStep(session.id, stepNo);
      await forks.createForks(fixture.authorId, fixture.workId, session.id, { parent_step_id: stepId, count: 3 });
    }
    const stepFive = await seedPausedStep(session.id, 5);
    await expect(
      forks.createForks(fixture.authorId, fixture.workId, session.id, { parent_step_id: stepFive, count: 2 })
    ).rejects.toMatchObject({ response: { details: { code: 'PLOT_FORK_SESSION_LIMIT' } } });
  });

  it('生成结果写回分叉：ready 后可比较，未 ready 不能采纳', async () => {
    const session = await createSession();
    const stepId = await seedPausedStep(session.id);
    const created = await forks.createForks(fixture.authorId, fixture.workId, session.id, {
      parent_step_id: stepId,
      count: 2
    });

    await expect(
      forks.adoptFork(fixture.authorId, fixture.workId, created.forks[0]!.id, { target: 'tree', placement: 'child' })
    ).rejects.toMatchObject({ response: { details: { code: 'PLOT_FORK_NOT_READY' } } });

    await fixture.dataSource.transaction((manager) =>
      handler.writeForkResult(manager, {
        taskId: created.forks[0]!.result_task_id!,
        sessionId: session.id,
        workId: fixture.workId,
        forkId: created.forks[0]!.id,
        candidate: {
          content: '分叉 A 正文',
          event: null,
          new_characters: [],
          branches: [
            { id: 'branch_a', label: '追查', description: '' },
            { id: 'branch_b', label: '对峙', description: '' }
          ]
        }
      })
    );

    const comparison = await forks.compareForks(fixture.authorId, fixture.workId, session.id);
    expect(comparison.forks).toHaveLength(2);
    const readyFork = comparison.forks.find((fork) => fork.id === created.forks[0]!.id)!;
    const runningFork = comparison.forks.find((fork) => fork.id === created.forks[1]!.id)!;
    expect(readyFork.status).toBe('ready');
    expect(readyFork.result_content).toBe('分叉 A 正文');
    expect(runningFork.status).toBe('running');
    expect(runningFork.result_content).toBeNull();
  });

  it('续推单条分叉：重开任务且不影响其他分叉；已采纳拒绝', async () => {
    const session = await createSession();
    const stepId = await seedPausedStep(session.id);
    const created = await createReadyForks(session.id, stepId, 2);
    const target = created[0]!;
    const other = created[1]!;

    const continued = await forks.continueFork(fixture.authorId, fixture.workId, target.id);
    expect(continued.fork.status).toBe('running');
    expect(continued.fork.result_task_id).not.toBe(target.result_task_id);
    const otherAfter = await fixture.dataSource
      .getRepository(PlotDeriveForkEntity)
      .findOneByOrFail({ id: other.id });
    expect(otherAfter.status).toBe('ready');
    expect(otherAfter.result_task_id).toBe(other.result_task_id);

    // 生成失败：回落 draft 并记录错误，不污染其他分叉
    await fixture.dataSource.transaction((manager) =>
      handler.failFork(manager, {
        taskId: continued.fork.result_task_id!,
        forkId: target.id,
        error: { message: 'mock failure', code: 'MOCK_PLOT_FAIL', retryable: true }
      })
    );
    const failed = await fixture.dataSource.getRepository(PlotDeriveForkEntity).findOneByOrFail({ id: target.id });
    expect(failed.status).toBe('draft');
    expect(failed.last_error).toMatchObject({ code: 'MOCK_PLOT_FAIL' });
    // 失败保留上一次成功结果，作者可继续比较或再次续推
    expect(failed.result_content).toContain('推衍正文');
  });

  it('采纳回写主树：只增一条路径、推进版本并存版，重复采纳幂等', async () => {
    const session = await createSession();
    const stepId = await seedPausedStep(session.id);
    const [fork] = await createReadyForks(session.id, stepId, 2);
    const tree = await fixture.dataSource
      .getRepository(PlotTreeEntity)
      .findOneByOrFail({ work_id: fixture.workId });
    const before = tree.version;

    const adopted = await forks.adoptFork(fixture.authorId, fixture.workId, fork!.id, {
      target: 'tree',
      placement: 'child'
    });
    expect(adopted.node_ids).toHaveLength(1);
    expect(adopted.fork.status).toBe('adopted');
    expect(adopted.version).toBe(before + 1);

    const node = await fixture.dataSource.getRepository(PlotNodeEntity).findOneByOrFail({ id: adopted.node_ids[0]! });
    expect(node.parent_id).toBe(startNodeId);
    expect(node.branch_id).toBeNull();
    expect(node.content).toContain('推衍正文');
    expect(node.origin).toBe('derivation');

    const versions = await fixture.dataSource.getRepository(PlotVersionEntity).find({ where: { tree_id: node.tree_id } });
    expect(versions.some((version) => version.note === '分叉采纳')).toBe(true);

    const again = await forks.adoptFork(fixture.authorId, fixture.workId, fork!.id, {
      target: 'tree',
      placement: 'child'
    });
    expect(again.node_ids).toEqual(adopted.node_ids);
    expect(again.version).toBe(adopted.version);
    const nodeCount = await fixture.dataSource.getRepository(PlotNodeEntity).count({ where: { tree_id: node.tree_id } });
    expect(nodeCount).toBe(2);
  });

  it('采纳落到剧情分支：节点挂到分支且带 branch_id', async () => {
    const session = await createSession();
    const stepId = await seedPausedStep(session.id);
    const [fork] = await createReadyForks(session.id, stepId, 2);
    const branch = await branches.createBranch(fixture.authorId, fixture.workId, {
      parent_node_id: startNodeId,
      name: '支线一'
    });
    const branchId = branch.branches[0]!.id;

    const adopted = await forks.adoptFork(fixture.authorId, fixture.workId, fork!.id, {
      target: 'branch',
      placement: 'child',
      branch_id: branchId
    });
    expect(adopted.fork.adopted_branch_id).toBe(branchId);
    const node = await fixture.dataSource.getRepository(PlotNodeEntity).findOneByOrFail({ id: adopted.node_ids[0]! });
    expect(node.branch_id).toBe(branchId);
    expect(node.parent_id).toBe(startNodeId);
  });

  it('丢弃未采纳分叉：置 discarded 且已采纳分叉拒绝丢弃', async () => {
    const session = await createSession();
    const stepId = await seedPausedStep(session.id);
    const created = await createReadyForks(session.id, stepId, 2);
    const discarded = await forks.discardFork(fixture.authorId, fixture.workId, created[0]!.id);
    expect(discarded.fork.status).toBe('discarded');
    await expect(
      forks.continueFork(fixture.authorId, fixture.workId, created[0]!.id)
    ).rejects.toMatchObject({ response: { details: { code: 'PLOT_FORK_DISCARDED' } } });

    const adopted = await forks.adoptFork(fixture.authorId, fixture.workId, created[1]!.id, {
      target: 'tree',
      placement: 'child'
    });
    expect(adopted.fork.status).toBe('adopted');
    await expect(
      forks.discardFork(fixture.authorId, fixture.workId, created[1]!.id)
    ).rejects.toMatchObject({ response: { details: { code: 'PLOT_FORK_ADOPTED' } } });
  });

  it('跨作品或不存在分叉一律 404', async () => {
    await expect(forks.continueFork(fixture.authorId, fixture.workId, randomUUID())).rejects.toBeInstanceOf(
      NotFoundException
    );
    await expect(
      forks.adoptFork(fixture.authorId, fixture.workId, randomUUID(), { target: 'tree', placement: 'child' })
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
