import { Inject, Injectable, Optional } from '@nestjs/common';
import type { WorkflowPlatform } from '@storyforge/contracts';
import { env as defaultEnv } from '../config/env';
import { SiteConfigService } from '../site-config/site-config.service';
import { CollabUpstreamError, timeoutError, upstreamFailedError } from './channel/collab-upstream.error';
import type {
  WorkflowPlatformAdapter,
  WorkflowPlatformRunContext,
  WorkflowPlatformRunResult
} from './workflow-platform.types';

// Flowise 工作流适配器所需环境变量子集（便于单测注入替身；显式允许 undefined）
export interface FlowiseWorkflowEnv {
  FLOWISE_BASE_URL?: string | undefined;
  FLOWISE_API_KEY?: string | undefined;
  COLLAB_HTTP_TIMEOUT_MS?: number | undefined;
}

// 06 域批次 4（T4.3）· Flowise 工作流适配器
// 按其公开预测接口定型：POST {FLOWISE_BASE_URL}/api/v1/prediction/{chatflowId}
//   - chatflow 标识取 platform_config.workflow_id（与既有 FlowiseChannel 的 chatflowId 口径一致）
//   - 覆盖变量走 overrideConfig（不伪造平台私有特性、不传凭据）
//   - 凭据优先级 = site_config 平台凭据 > env（与 FlowiseChannel 一致）
// 凭据未到位时以替身与协议契约验证，发布说明标注「未真实联通」。
@Injectable()
export class FlowiseWorkflowAdapter implements WorkflowPlatformAdapter {
  readonly platform: WorkflowPlatform = 'flowise';

  constructor(
    @Optional() private readonly envProvider: FlowiseWorkflowEnv = defaultEnv,
    @Inject(SiteConfigService) private readonly siteConfig?: SiteConfigService
  ) {}

  validateConfig(platformConfig: Record<string, unknown>): string | null {
    const chatflowId = platformConfig.workflow_id;
    if (typeof chatflowId !== 'string' || chatflowId.trim() === '') {
      return 'Flowise 工作流未配置 chatflow 标识，不可运行';
    }
    return null;
  }

  buildRequest(ctx: WorkflowPlatformRunContext): Record<string, unknown> {
    return {
      question: typeof ctx.parameters.question === 'string' ? ctx.parameters.question : '',
      history: [],
      overrideConfig: {
        sessionId: ctx.taskId,
        ...ctx.parameters
      }
    };
  }

  async run(ctx: WorkflowPlatformRunContext): Promise<WorkflowPlatformRunResult> {
    const credentials = (await this.siteConfig?.getPlatformCredentials(ctx.authorId)) ?? {};
    const flowiseCreds = credentials.flowise ?? {};
    const baseUrl = flowiseCreds.base_url ?? this.envProvider.FLOWISE_BASE_URL;
    const apiKey = flowiseCreds.api_key ?? this.envProvider.FLOWISE_API_KEY;
    if (!baseUrl || !apiKey) {
      throw new CollabUpstreamError('Flowise 通道未配置', false, 'COLLAB_CHANNEL_NOT_CONFIGURED');
    }
    const timeoutMs = this.envProvider.COLLAB_HTTP_TIMEOUT_MS ?? 120_000;
    const url = `${baseUrl.replace(/\/+$/, '')}/api/v1/prediction/${encodeURIComponent(ctx.upstreamId)}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(this.buildRequest(ctx)),
        signal: controller.signal
      });
      if (!response.ok) throw upstreamFailedError(`Flowise 返回 ${response.status}`);
      const data = (await response.json()) as { text?: unknown };
      if (typeof data.text !== 'string' || data.text.trim() === '') {
        throw upstreamFailedError('Flowise 响应缺少有效 text');
      }
      return { data: { text: data.text } };
    } catch (error) {
      if (error instanceof CollabUpstreamError) throw error;
      if (error instanceof Error && error.name === 'AbortError') throw timeoutError(`Flowise 请求超时 ${timeoutMs}ms`);
      throw upstreamFailedError(`Flowise 请求失败: ${error instanceof Error ? error.message : '未知错误'}`);
    } finally {
      clearTimeout(timer);
    }
  }

  mapError(raw: unknown): string {
    const message = typeof raw === 'string' ? raw : 'Flowise 工作流运行失败';
    return `Flowise 工作流运行失败: ${message}`.trim();
  }
}
