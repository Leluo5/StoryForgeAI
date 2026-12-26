import { randomUUID } from 'node:crypto';
import { BadGatewayException, GatewayTimeoutException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { ArkClawChatResponse } from '@storyforge/contracts';
import { z } from 'zod';
import type { AuditService } from '../revision/audit.service';

const a2aTaskResponseSchema = z.object({
  result: z.object({
    kind: z.literal('task'),
    status: z.object({
      state: z.literal('completed'),
      message: z.object({
        parts: z.array(z.object({ kind: z.string(), text: z.string().optional() }).passthrough())
      }).passthrough()
    }).passthrough()
  }).passthrough(),
  error: z.never().optional()
}).passthrough();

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
    private readonly audit?: ArkClawAuditPort
  ) {}

  async chat(message: string, authorId?: string): Promise<ArkClawChatResponse> {
    if (!this.endpoint) throw new ServiceUnavailableException('ArkClaw 服务尚未配置');

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(this.endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: randomUUID(),
            method: 'message/send',
            params: {
              message: {
                parts: [{ kind: 'text', text: message }],
                messageId: randomUUID(),
                role: 'user'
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

      const parsed = a2aTaskResponseSchema.safeParse(payload);
      if (!parsed.success) {
        await this.writeAudit(authorId, 'arkclaw_chat_failed', 'invalid_response', message.length);
        throw new BadGatewayException('ArkClaw 返回了无效响应');
      }
      const answer = parsed.data.result.status.message.parts
        .filter((part) => part.kind === 'text')
        .map((part) => part.text ?? '')
        .join('');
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
