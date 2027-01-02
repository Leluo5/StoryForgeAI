import { randomUUID } from 'node:crypto';
import { BadGatewayException, GatewayTimeoutException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { ArkClawChatResponse } from '@storyforge/contracts';
import { z } from 'zod';
import type { AuditService } from '../revision/audit.service';
import { parsePublicHttpUrl } from './arkclaw-a2a-url';

/** A2A 协议版本差异：1.0 方法名大写（SendMessage）且结果在 result.task；0.3 为 message/send + status.message */
const A2A_METHOD: Record<string, string> = { '1.0': 'SendMessage', '0.3': 'message/send' };

/** v1.0 成功形态：result.task.artifacts（正式回答取 name === 'reply' 的 parts，不取 status.message 过程信息） */
const a2aArtifactSchema = z.object({
  name: z.string().optional(),
  parts: z.array(z.object({ kind: z.string().optional(), text: z.string().optional() }).passthrough())
}).passthrough();

const a2aTaskV1Schema = z.object({
  result: z.object({
    task: z.object({
      status: z.object({ state: z.string() }).passthrough(),
      artifacts: z.array(a2aArtifactSchema)
    }).passthrough()
  }).passthrough(),
  error: z.never().optional()
}).passthrough();

/** 0.3 兼容形态（历史线）：result 即 task，回答在 status.message.parts */
const a2aTaskV03Schema = z.object({
  result: z.object({
    kind: z.literal('task'),
    status: z.object({
      state: z.string(),
      message: z.object({
        parts: z.array(z.object({ kind: z.string(), text: z.string().optional() }).passthrough())
      }).passthrough()
    }).passthrough()
  }).passthrough(),
  error: z.never().optional()
}).passthrough();

/** 文本 parts 合并（只取 kind 为 text / 缺省 kind 的段） */
function joinTextParts(parts: ReadonlyArray<{ kind?: string | undefined; text?: string | undefined }>): string {
  return parts
    .filter((part) => part.kind === undefined || part.kind === 'text')
    .map((part) => part.text ?? '')
    .join('');
}

/** 06 域批次 5（T5.4）：ArkClaw 审计端口（只记长度与状态码，不记正文/密钥） */
export interface ArkClawAuditPort {
  record(
    actorId: string | null,
    action: string,
    targetType: string,
    targetId: string | null,
    detail: Record<string, unknown>
  ): Promise<unknown>;
}

@Injectable()
export class ArkClawService {
  constructor(
    private readonly endpoint: string | undefined,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
    private readonly timeoutMs = 120_000,
    /** 06 域批次 5（T5.4）：审计端口（成功/失败各写一条，只记长度与状态码）；未注入时不审计 */
    private readonly audit?: ArkClawAuditPort,
    /** A2A 对齐项（env 注入）：协议版本 / message.role / 鉴权请求头（完整「头名: 值」） */
    private readonly a2aOptions: { protocolVersion?: string; role?: string; authHeader?: string | undefined } = {}
  ) {
    if (this.endpoint) parsePublicHttpUrl(this.endpoint); // 配置错误启动即抛（fail fast）
  }

  async chat(message: string, authorId?: string): Promise<ArkClawChatResponse> {
    if (!this.endpoint) throw new ServiceUnavailableException('ArkClaw 服务尚未配置');

    // 安全约束：发请求前再校验一次 host（http / https；拒绝 localhost / 环回 / 私有 / 保留地址）
    parsePublicHttpUrl(this.endpoint);

    const protocol = this.a2aOptions.protocolVersion ?? '1.0';
    const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
    const authHeader = this.a2aOptions.authHeader;
    if (authHeader) {
      const sep = authHeader.indexOf(':');
      if (sep > 0) {
        headers[authHeader.slice(0, sep).trim()] = authHeader.slice(sep + 1).trim();
      } else {
        headers.Authorization = authHeader; // 只给了值没给头名 → 按标准 Authorization 承载
      }
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(this.endpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: randomUUID(),
            method: A2A_METHOD[protocol] ?? protocol,
            params: {
              message: {
                parts: [{ kind: 'text', text: message }],
                messageId: randomUUID(),
                role: this.a2aOptions.role ?? 'user'
              }
            }
          }),
          signal: controller.signal
        });
      } catch {
        if (controller.signal.aborted) {
          await this.writeAudit(authorId, 'arkclaw_chat_failed', 'timeout', message.length);
          throw new GatewayTimeoutException('ArkClaw 调用超时，请稍后手动重试');
        }
        await this.writeAudit(authorId, 'arkclaw_chat_failed', 'connect', message.length);
        throw new BadGatewayException('ArkClaw 连接失败，请稍后手动重试');
      }

      if (!response.ok) {
        await this.writeAudit(authorId, 'arkclaw_chat_failed', `http_${response.status}`, message.length);
        throw new BadGatewayException('ArkClaw 调用失败');
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        if (controller.signal.aborted) {
          await this.writeAudit(authorId, 'arkclaw_chat_failed', 'timeout', message.length);
          throw new GatewayTimeoutException('ArkClaw 调用超时，请稍后手动重试');
        }
        await this.writeAudit(authorId, 'arkclaw_chat_failed', 'invalid_response', message.length);
        throw new BadGatewayException('ArkClaw 返回了无效响应');
      }

      // 按协议版本解析：1.0 取 result.task.artifacts（正式回答只认 artifacts，不取 status 过程信息）；
      // 0.3 兼容历史线（result 即 task，回答在 status.message.parts）
      let answer: string;
      if (protocol === '0.3') {
        const parsed = a2aTaskV03Schema.safeParse(payload);
        if (!parsed.success || parsed.data.result.status.state !== 'completed') {
          await this.writeAudit(authorId, 'arkclaw_chat_failed', 'invalid_response', message.length);
          throw new BadGatewayException('ArkClaw 返回了无效响应');
        }
        answer = joinTextParts(parsed.data.result.status.message.parts);
      } else {
        const parsed = a2aTaskV1Schema.safeParse(payload);
        if (!parsed.success || parsed.data.result.task.status.state !== 'TASK_STATE_COMPLETED') {
          await this.writeAudit(authorId, 'arkclaw_chat_failed', 'invalid_response', message.length);
          throw new BadGatewayException('ArkClaw 返回了无效响应');
        }
        const artifacts = parsed.data.result.task.artifacts;
        const reply = artifacts.find((artifact) => artifact.name === 'reply') ?? artifacts[0];
        answer = reply ? joinTextParts(reply.parts) : '';
      }
      if (!answer.trim()) {
        await this.writeAudit(authorId, 'arkclaw_chat_failed', 'empty_answer', message.length);
        throw new BadGatewayException('ArkClaw 返回了无效响应');
      }
      await this.writeAudit(authorId, 'arkclaw_chat_succeeded', 'ok', message.length);
      return { answer };
    } finally {
      clearTimeout(timeout);
    }
  }

  /** 06 域批次 5（T5.4）：审计只记长度与状态码，不记正文/上游密钥；审计失败不阻断主流程 */
  private async writeAudit(authorId: string | undefined, action: string, status: string, inputLength: number): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.record(
        authorId ?? null,
        action,
        'arkclaw_chat',
        null,
        { status, input_length: inputLength }
      );
    } catch {
      // 审计失败静默（成本护栏不因审计问题放大错误）
    }
  }
}
