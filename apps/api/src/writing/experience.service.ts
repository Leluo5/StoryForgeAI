import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Response } from 'express';
import { DataSource } from 'typeorm';
import type {
  ChatExperienceRequest,
  ChatExperienceEvent,
  PublicWork,
  VerifyWorkAccessRequest
} from '@storyforge/contracts';
import { WorkEntity } from '../database/work.entity';
import { env } from '../config/env';

/** D-3=C（HttpOnly Cookie）体验访问令牌的 Cookie 名；chat 优先读 Cookie，兼容 X-Access-Token */
export const EXPERIENCE_TOKEN_COOKIE = 'storyforge_experience_token';

/** 访问令牌有效期 12h（对齐旧 C-001 过期语义） */
export const EXPERIENCE_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

/** SSE 心跳注释帧间隔：只防网关空闲超时掐断连接，不携带语义（T2.1） */
export const STREAM_HEARTBEAT_MS = 15_000;

/** 非 2xx 状态 → 可读降级文案（T2.1；不再透出原始 `Coze 返回 <status>`） */
export function upstreamStatusMessage(status: number): string {
  if (status === 401 || status === 403) return '上游凭据无效或已过期，请联系维护人';
  if (status === 429) return '上游限流，请稍后重试';
  if (status >= 500) return '上游服务异常，请稍后重试';
  return `上游返回 ${status}，请稍后重试`;
}

/** 流式链路异常 → 可读降级文案（T2.1）：上游超时 / 网络异常 / 其他分型 */
export function streamErrorMessage(error: unknown): string {
  if (error instanceof Error && error.name === 'TimeoutError') return '上游响应超时，请稍后重试';
  if (error instanceof Error) return '网络异常，无法连接上游服务，请稍后重试';
  return '对话失败，请稍后重试';
}

const secretLogger = new Logger('ExperienceTokenSecret');
let cachedSecret: string | null = null;

/**
 * 体验令牌签名密钥（T1.1 / D-4=A）。
 * - 生产：env 层已强制要求 EXPERIENCE_TOKEN_SECRET，缺失即启动失败；
 * - 开发 / 测试：显式降级为「进程级随机密钥」并告警——不再使用源码固定字符串，
 *   否则任何人都能用仓库里的常量伪造任意作品的体验令牌。
 * 随机密钥的代价：多进程不共享（只有 api 进程签发与校验，worker 不参与），重启后旧令牌失效，
 * 客户端重新 verify 即可。
 */
export function resolveExperienceTokenSecret(): string {
  if (cachedSecret) return cachedSecret;
  if (env.EXPERIENCE_TOKEN_SECRET) {
    cachedSecret = env.EXPERIENCE_TOKEN_SECRET;
    return cachedSecret;
  }
  cachedSecret = randomBytes(32).toString('hex');
  secretLogger.warn(
    '未配置 EXPERIENCE_TOKEN_SECRET：已降级为进程级随机密钥（重启后旧体验令牌失效）。生产环境必须显式配置（≥32 位）。'
  );
  return cachedSecret;
}

/** 访问码恒时比较（T1.3）：长度不等直接拒绝，避免逐字符比较泄露前缀信息 */
export function accessCodeMatches(expected: string, provided: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}


/** 体验端公开作品视图（隐藏 pat_token / access_code） */
function toPublicWork(work: WorkEntity): PublicWork {
  return {
    id: work.id,
    name: work.title,
    description: work.description,
    icon_url: work.icon_url,
    coze_bot_id: work.coze_bot_id,
    interaction_type: work.interaction_type,
    system_prompt: work.system_prompt,
    prologue: work.prologue,
    suggested_questions: (Array.isArray(work.suggested_questions) ? work.suggested_questions : []).filter(
      (item): item is string => typeof item === 'string'
    ),
    parameters: (Array.isArray(work.parameters) ? work.parameters : []).filter(
      (item): item is Record<string, unknown> => typeof item === 'object' && item !== null
    ),
    model_name: work.model_name,
    response_format: work.response_format,
    requires_access_code: Boolean(work.access_code),
    created_at: work.created_at.toISOString(),
    updated_at: work.updated_at.toISOString()
  };
}

/** 签名访问 token：`<workId>.<expiresAtMs>.<hmac>`，服务端无状态校验，防伪造 */
function signAccessToken(workId: string): string {
  const expiresAt = Date.now() + EXPERIENCE_TOKEN_TTL_MS;
  const payload = `${workId}.${expiresAt}`;
  const sig = createHmac('sha256', resolveExperienceTokenSecret()).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

/** 校验访问 token；返回是否有效（未过期且签名匹配且 workId 一致） */
function isAccessTokenValid(token: string, workId: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const payloadWorkId = parts[0] ?? '';
  const expiresAtStr = parts[1] ?? '';
  const sig = parts[2] ?? '';
  if (payloadWorkId !== workId) return false;
  const expiresAt = Number(expiresAtStr);
  if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) return false;
  const expected = createHmac('sha256', resolveExperienceTokenSecret()).update(`${workId}.${expiresAtStr}`).digest('hex');
  const a = Buffer.from(sig, 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * F3 在线体验服务：公开列表 / 详情 / 访问码验证 / SSE 流式聊天。
 * 访问控制语义对齐旧架构 require_work_access：
 *  - 作品未公开 → 403
 *  - 设了访问码 → 需 verify 颁发的签名 token（D-3=C：来自 HttpOnly Cookie，
 *    过渡期兼容 X-Access-Token 请求头；token 与 workId 绑定，跨作品无效）
 */
@Injectable()
export class ExperienceService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async listPublicWorks(): Promise<PublicWork[]> {
    const works = await this.dataSource.getRepository(WorkEntity).find({
      where: { is_public: true },
      order: { updated_at: 'DESC' }
    });
    return works.map(toPublicWork);
  }

  async getPublicWork(workId: string): Promise<PublicWork> {
    const work = await this.findPublicWork(workId);
    return toPublicWork(work);
  }

  /** 访问码验证：无码直接放行；有码比对（恒时），通过后颁发签名 token */
  async verifyAccess(workId: string, input: VerifyWorkAccessRequest): Promise<{ granted: boolean; token: string | null }> {
    const work = await this.findPublicWork(workId);
    if (!work.access_code) {
      return { granted: true, token: null };
    }
    if (!accessCodeMatches(work.access_code, input.access_code)) {
      throw new UnauthorizedException('访问码错误');
    }
    return { granted: true, token: signAccessToken(workId) };
  }

  /**
   * SSE 流式聊天：校验访问 → 转发 Coze /v3/chat（stream=true）为 delta/done/error 事件。
   * 复用旧架构 _build_coze_chat_request 语义：conversation_id 走 Query，消息 content_type 区分 text/object_string。
   */
  async chatStream(params: {
    workId: string;
    input: ChatExperienceRequest;
    accessToken: string | null;
    response: Response;
  }): Promise<void> {
    const { workId, input, accessToken, response } = params;
    const work = await this.findPublicWork(workId);
    // 访问控制：设了访问码则必须携带有效 token
    if (work.access_code && !(accessToken && isAccessTokenValid(accessToken, workId))) {
      throw new ForbiddenException('需要验证访问码');
    }
    if (!work.coze_bot_id || !work.pat_token) {
      throw new NotFoundException('该作品未配置对话能力');
    }

    const base = (env.COZE_API_BASE ?? 'https://api.coze.com').replace(/\/+$/, '');
    const url = `${base}/v3/chat`;
    const headers = {
      Authorization: `Bearer ${work.pat_token}`,
      'Content-Type': 'application/json'
    };
    const body: Record<string, unknown> = {
      bot_id: work.coze_bot_id,
      user_id: input.user_id,
      stream: true,
      auto_save_history: true,
      additional_messages: []
    };
    if (input.conversation_id) {
      body.conversation_id = input.conversation_id;
    }
    body.additional_messages = [{
      role: 'user',
      content: input.message,
      content_type: 'text'
    }];

    // SSE 响应头
    response.setHeader('Content-Type', 'text/event-stream');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();

    let conversationId: string | null = input.conversation_id ?? null;
    // T2.1：终态只发一次（done / error 二选一），随后 response.end() 关闭连接
    let terminalSent = false;
    const emitTerminal = (event: ChatExperienceEvent): void => {
      if (terminalSent) return;
      terminalSent = true;
      this.emitEvent(response, event);
      response.end();
    };
    // T2.1：网关心跳注释帧，防空闲超时掐断长回复
    const heartbeat = setInterval(() => {
      if (!response.writableEnded) response.write(': ping\n\n');
    }, STREAM_HEARTBEAT_MS);

    try {
      const upstream = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(env.EXPERIENCE_STREAM_TIMEOUT_MS)
      });
      if (!upstream.ok) {
        emitTerminal({ type: 'error', message: upstreamStatusMessage(upstream.status) });
        return;
      }
      const contentType = upstream.headers.get('content-type') ?? '';
      if (!contentType.includes('text/event-stream')) {
        // Coze 业务失败（HTTP200 + JSON 错误体）：透出上游错误
        const errText = await upstream.text();
        let message = errText.slice(0, 200);
        try {
          const errObj = JSON.parse(errText) as { msg?: string; message?: string };
          message = errObj.msg ?? errObj.message ?? message;
        } catch { /* 保持 text 截断 */ }
        emitTerminal({ type: 'error', message });
        return;
      }

      const reader = upstream.body?.getReader();
      if (!reader) {
        emitTerminal({ type: 'error', message: '上游无响应体，请稍后重试' });
        return;
      }
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        // 按 SSE 帧解析（\n\n 分隔）
        let idx: number;
        while ((idx = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          this.handleFrame(frame, (evt) => {
            if (evt.type === 'done' && evt.conversation_id) conversationId = evt.conversation_id;
            if (evt.type === 'done' || evt.type === 'error') emitTerminal(evt);
            else this.emitEvent(response, evt);
          });
        }
      }
      // 上游正常结束：若未收到 completed / failed 帧（如流被截断），补发终态
      if (!terminalSent) emitTerminal({ type: 'done', conversation_id: conversationId });
    } catch (error) {
      emitTerminal({ type: 'error', message: streamErrorMessage(error) });
    } finally {
      clearInterval(heartbeat);
    }
  }

  /** 解析单个 Coze SSE 帧，映射为统一契约事件 */
  private handleFrame(frame: string, push: (event: ChatExperienceEvent) => void): void {
    let eventName = '';
    let dataStr = '';
    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
    }
    if (!dataStr) return;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(dataStr) as Record<string, unknown>;
    } catch {
      return;
    }
    const msgData = (data.data && typeof data.data === 'object')
      ? (data.data as Record<string, unknown>)
      : data;

    if (eventName === 'conversation.message.delta' || msgData.type === 'answer') {
      const content = typeof msgData.content === 'string' ? msgData.content : '';
      if (content) push({ type: 'delta', content });
    } else if (eventName === 'conversation.chat.completed') {
      const convId = (msgData.conversation_id as string) || (msgData.id as string) || null;
      push({ type: 'done', conversation_id: convId });
    } else if (eventName === 'conversation.chat.failed') {
      const message = (msgData.msg as string) || (msgData.error_msg as string) || '对话失败，请稍后重试';
      push({ type: 'error', message });
    }
  }

  private emitEvent(response: Response, event: ChatExperienceEvent): void {
    response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  }

  private async findPublicWork(workId: string): Promise<WorkEntity> {
    const work = await this.dataSource.getRepository(WorkEntity).findOneBy({ id: workId });
    if (!work) throw new NotFoundException('作品不存在');
    if (!work.is_public) throw new ForbiddenException('该作品未公开');
    return work;
  }
}
