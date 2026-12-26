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

// n8n 工作流适配器所需环境变量子集（便于单测注入替身；显式允许 undefined）
export interface N8nWorkflowEnv {
  N8N_WEBHOOK_BASE_URL?: string | undefined;
  N8N_WEBHOOK_AUTH_HEADER?: string | undefined;
  N8N_WEBHOOK_AUTH_TOKEN?: string | undefined;
  COLLAB_HTTP_TIMEOUT_MS?: number | undefined;
}

// 06 域批次 4（T4.3）· n8n 工作流适配器
// 按 Webhook 公开协议定型：POST {webhookUrl}（n8n Webhook 触发器）
//   - Webhook URL 取 platform_config.workflow_id（完整 URL 形如 https://n8n.example/webhook/xxx）
//   - 可选鉴权头（平台私有特性「由平台托管」）：Authorization 头由 env 注入，不落在 platform_config
//   - 响应映射：n8n 返回任意 JSON 透传，非 2xx 经 mapError 归一化
// 凭据未到位时以替身与协议契约验证，发布说明标注「未真实联通」。
@Injectable()
export class N8nWorkflowAdapter implements WorkflowPlatformAdapter {
  readonly platform: WorkflowPlatform = 'n8n';

  constructor(
    @Optional() private readonly envProvider: N8nWorkflowEnv = defaultEnv,
    @Inject(SiteConfigService) private readonly siteConfig?: SiteConfigService
  ) {}

  validateConfig(platformConfig: Record<string, unknown>): string | null {
    const id = platformConfig.workflow_id;
    if (typeof id !== 'string' || id.trim() === '') {
      return 'n8n 工作流未配置 webhook 标识，不可运行';
    }
    if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) {
      return 'n8n webhook 标识不合法';
    }
    return null;
  }

  buildRequest(ctx: WorkflowPlatformRunContext): Record<string, unknown> {
    // n8n Webhook 触发器接收任意 JSON；运行参数整体透传
    return ctx.parameters ?? {};
  }

  async run(ctx: WorkflowPlatformRunContext): Promise<WorkflowPlatformRunResult> {
    const credentials = (await this.siteConfig?.getPlatformCredentials(ctx.authorId)) ?? {};
    const n8nCreds = credentials.n8n ?? {};
    const webhookBase = n8nCreds.webhook_url ?? this.envProvider.N8N_WEBHOOK_BASE_URL;
    const authHeader = this.envProvider.N8N_WEBHOOK_AUTH_HEADER ?? 'Authorization';
    const authToken = n8nCreds.token ?? this.envProvider.N8N_WEBHOOK_AUTH_TOKEN ?? '';

    if (!webhookBase) {
      throw new CollabUpstreamError('n8n Webhook 未配置', false, 'COLLAB_CHANNEL_NOT_CONFIGURED');
    }
    const webhookUrl = `${webhookBase.replace(/\/+$/, '')}/${ctx.upstreamId.replace(/^\/+/, '')}`;
    if (!webhookUrl) {
      throw new CollabUpstreamError('n8n Webhook 未配置', false, 'COLLAB_CHANNEL_NOT_CONFIGURED');
    }
    const timeoutMs = this.envProvider.COLLAB_HTTP_TIMEOUT_MS ?? 120_000;

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (authToken) headers[authHeader] = `Bearer ${authToken}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(webhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(this.buildRequest(ctx)),
        signal: controller.signal
      });
      if (!response.ok) throw upstreamFailedError(`n8n 返回 ${response.status}`);
      const text = await response.text();
      let data: unknown = text;
      if (text.trim() !== '') {
        try {
          data = JSON.parse(text) as unknown;
        } catch {
          data = text;
        }
      }
      return { data };
    } catch (error) {
      if (error instanceof CollabUpstreamError) throw error;
      if (error instanceof Error && error.name === 'AbortError') throw timeoutError(`n8n 请求超时 ${timeoutMs}ms`);
      throw upstreamFailedError(`n8n 请求失败: ${error instanceof Error ? error.message : '未知错误'}`);
    } finally {
      clearTimeout(timer);
    }
  }

  mapError(raw: unknown): string {
    const message = typeof raw === 'string' ? raw : 'n8n 工作流运行失败';
    return `n8n 工作流运行失败: ${message}`.trim();
  }
}
