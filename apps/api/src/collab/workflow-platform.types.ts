import type { WorkflowPlatform } from '@storyforge/contracts';

// ─────────────────────────────────────────────────────────────
// 06 域批次 4（T4.2）· 工作流平台适配层抽象
// 端口定义：任务处理器（WorkflowRunHandler）只依赖 WorkflowPlatformRegistry，
// 三家平台（Coze / Flowise / n8n）各自实现 WorkflowPlatformAdapter 并按 platform 注册。
// 原则（D-1=B）：
//   - validateConfig / buildRequest / run / mapError 四段职责分离，便于替身与契约验证
//   - 未知平台一律 400 WORKFLOW_PLATFORM_UNSUPPORTED，不静默回落 Coze（出口判据 3）
//   - 平台私有特性「由平台托管、不伪造覆盖」；凭据未到位时只以替身与协议契约验证
// ─────────────────────────────────────────────────────────────

/** 适配器运行上下文（由 WorkflowRunHandler 从任务 input_summary 组装） */
export interface WorkflowPlatformRunContext {
  /** 本地 ai_workflows.id（归属 / 审计用） */
  workflowId: string;
  /** 作者 ID（site_config 作者级凭据接管用） */
  authorId: string;
  /** 任务 ID（幂等 / 审计） */
  taskId: string;
  /** 上游工作流标识（如 Coze workflow_id / Flowise chatflowId / n8n Webhook URL） */
  upstreamId: string;
  /** 平台配置（非敏感标识，已由契约 strict 校验） */
  platformConfig: Record<string, unknown>;
  /** 运行参数（客户端透传，缺省 {}） */
  parameters: Record<string, unknown>;
}

/** 适配器运行结果（写入任务 input_summary.data / succeeded 事件） */
export interface WorkflowPlatformRunResult {
  /** 平台原始响应（结构由各平台契约定义） */
  data: unknown;
  /** 上游响应非零码 / 协议错误时的可读消息（mapError 归一化后） */
  error?: string;
}

/**
 * 工作流平台适配器端口。
 * 职责分离：
 *   - validateConfig：校验 platform_config 是否满足该平台运行前提（缺上游标识 → 可读错误）
 *   - buildRequest：把 run 上下文组装为该平台公开协议的请求体（纯函数，便于单测）
 *   - run：实际发起上游调用（凭据解析 + fetch + 错误映射）
 *   - mapError：把上游非零码 / HTTP 错误归一化为可读消息（不暴露上游原始响应）
 */
export interface WorkflowPlatformAdapter {
  readonly platform: WorkflowPlatform;

  /** 校验平台配置是否满足运行前提；不满足返回可读错误，满足返回 null */
  validateConfig(platformConfig: Record<string, unknown>): string | null;

  /** 组装该平台公开协议的请求体（纯函数；不含凭据，凭据由 run 阶段注入） */
  buildRequest(ctx: WorkflowPlatformRunContext): Record<string, unknown>;

  /** 发起上游调用，返回结构化结果；协议错误经 mapError 归一化 */
  run(ctx: WorkflowPlatformRunContext): Promise<WorkflowPlatformRunResult>;

  /** 把上游非零码 / HTTP 错误归一化为可读消息（脱敏，不暴露原始响应） */
  mapError(raw: unknown): string;
}
