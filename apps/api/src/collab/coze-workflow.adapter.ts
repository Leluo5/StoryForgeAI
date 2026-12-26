import { Inject, Injectable, Optional } from '@nestjs/common';
import type { WorkflowPlatform } from '@storyforge/contracts';
import { CozeImportClient } from './coze-import.client';
import type {
  WorkflowPlatformAdapter,
  WorkflowPlatformRunContext,
  WorkflowPlatformRunResult
} from './workflow-platform.types';

// 06 域批次 4（T4.2 / T4.3）· Coze 工作流适配器
// 收敛 M4-T7 既有运行契约（POST /v1/workflow/run 非流式）进适配层，行为零变更：
//   - 上游标识取 platform_config.workflow_id（缺 → validateConfig 给出可读错误）
//   - 请求体 { workflow_id, parameters }，凭据由 CozeImportClient 解析（site_config > env）
//   - code !== 0 经 mapError 归一化为可读消息（不暴露上游原始响应）
@Injectable()
export class CozeWorkflowAdapter implements WorkflowPlatformAdapter {
  readonly platform: WorkflowPlatform = 'coze';

  constructor(@Optional() @Inject(CozeImportClient) private readonly coze?: CozeImportClient) {}

  validateConfig(platformConfig: Record<string, unknown>): string | null {
    const upstreamId = platformConfig.workflow_id;
    if (typeof upstreamId !== 'string' || upstreamId.trim() === '') {
      return '工作流未配置上游 workflow_id，不可运行';
    }
    return null;
  }

  buildRequest(ctx: WorkflowPlatformRunContext): Record<string, unknown> {
    return { workflow_id: ctx.upstreamId, parameters: ctx.parameters ?? {} };
  }

  async run(ctx: WorkflowPlatformRunContext): Promise<WorkflowPlatformRunResult> {
    if (!this.coze) {
      throw new Error('CozeWorkflowAdapter 未注入 CozeImportClient');
    }
    const response = await this.coze.runWorkflow(ctx.authorId, ctx.upstreamId, ctx.parameters ?? {});
    if (typeof response.code === 'number' && response.code !== 0) {
      return { data: response.data ?? null, error: this.mapError(response) };
    }
    return { data: response.data ?? null };
  }

  mapError(raw: unknown): string {
    const body = raw as { code?: unknown; msg?: unknown } | null | undefined;
    const code = typeof body?.code === 'number' ? body.code : '未知码';
    const msg = typeof body?.msg === 'string' ? body.msg : '';
    return `Coze 工作流运行失败: ${code} ${msg}`.trim();
  }
}
