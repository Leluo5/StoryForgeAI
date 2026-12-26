import { Inject, Injectable } from '@nestjs/common';
import { WorkflowPlatformRegistry } from './workflow-platform.registry';
import { upstreamFailedError } from './channel/collab-upstream.error';

// 06 域批次 4（T4.2 / T4.3）· 工作流运行处理器
// 读取任务 input_summary（workflow_id / platform / platform_config / parameters）
// → 经 WorkflowPlatformRegistry 按 platform 分发到对应适配器 → 返回结构化摘要（processor 写 succeeded）。
// 归属语义：workflow_id 是本地 ai_workflows.id；上游工作流 ID 取自 platform_config.workflow_id。
// 失败语义：缺上游 ID / 协议错误均映射为 CollabUpstreamError（不可重试 → 标 failed，防死循环）。
// 未知平台由注册表抛 400 WORKFLOW_PLATFORM_UNSUPPORTED（不静默回落 Coze，出口判据 3）。

export interface WorkflowRunTaskContext {
  taskId: string;
  authorId: string;
  workId: string | null;
  tool: string;
  inputSummary: Record<string, unknown>;
}

@Injectable()
export class WorkflowRunHandler {
  constructor(
    @Inject(WorkflowPlatformRegistry) private readonly registry: WorkflowPlatformRegistry
  ) {}

  async handle(ctx: WorkflowRunTaskContext): Promise<Record<string, unknown>> {
    const platformConfig =
      typeof ctx.inputSummary.platform_config === 'object' && ctx.inputSummary.platform_config !== null
        ? (ctx.inputSummary.platform_config as Record<string, unknown>)
        : {};
    const platform = typeof ctx.inputSummary.platform === 'string' && ctx.inputSummary.platform !== ''
      ? ctx.inputSummary.platform
      : 'coze';
    const adapter = this.registry.get(platform);

    const upstreamId = platformConfig.workflow_id;
    if (typeof upstreamId !== 'string' || upstreamId.trim() === '') {
      throw upstreamFailedError('工作流未配置上游 workflow_id，不可运行');
    }
    const configError = adapter.validateConfig(platformConfig);
    if (configError) {
      throw upstreamFailedError(configError);
    }

    const parameters =
      typeof ctx.inputSummary.parameters === 'object' && ctx.inputSummary.parameters !== null
        ? (ctx.inputSummary.parameters as Record<string, unknown>)
        : {};

    const runResult = await adapter.run({
      workflowId: ctx.inputSummary.workflow_id as string,
      authorId: ctx.authorId,
      taskId: ctx.taskId,
      upstreamId: upstreamId as string,
      platformConfig,
      parameters
    });

    if (runResult.error) {
      throw upstreamFailedError(runResult.error);
    }

    return {
      scope: 'workflow_run',
      channel: platform,
      workflow_id: ctx.inputSummary.workflow_id,
      data: runResult.data ?? null
    };
  }
}
