import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards
} from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  chatRoomContinueRequestSchema,
  chatRoomEventQuerySchema,
  chatRoomStepRequestSchema,
  createChatRoomRequestSchema,
  type ChatRoomContinueRequest,
  type ChatRoomEventQuery,
  type ChatRoomStepRequest,
  type CreateChatRoomRequest
} from '@storyforge/contracts';
import { SessionGuard } from '../auth/session.guard';
import { CsrfGuard } from '../auth/csrf.guard';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { ok, type AuthenticatedRequest } from '../common/http';
import { RuntimeFlagsService } from '../runtime-flags/runtime-flags.service';
import { CHAT_ROOM_DISABLED, ChatRoomService } from './chat-room.service';
import { ChatRoomSseService } from './chat-room.sse';

/**
 * F6 聊天室房间模型（M4-T2）HTTP 入口。
 * 7 端点：rooms CRUD（4）+ step（一步一断）+ continue（续跑）+ SSE 事件流。
 * 写操作经 SessionGuard + CsrfGuard；输入经 ZodValidationPipe。
 * 开关 PLOT_CHAT_ROOM 默认关（剧情规格闭环 T1.3 / F-06，与前端 plot.chatRoom 成对）：
 * 关闭时七端点一律 404 CHAT_ROOM_DISABLED（与资源不存在同口径，不泄露存在性），既有剧情树与 sync-room 不受影响。
 */
@Controller('works/:workId/chat-rooms')
@UseGuards(SessionGuard)
export class ChatRoomController {
  constructor(
    @Inject(ChatRoomService) private readonly chatRoomService: ChatRoomService,
    @Inject(ChatRoomSseService) private readonly chatRoomSseService: ChatRoomSseService,
    @Inject(RuntimeFlagsService) private readonly runtimeFlags: RuntimeFlagsService
  ) {}

  /** 服务端门禁：开关关闭时七端点一律 404（先于存在性校验，口径与 plot-diff 的 PLOT_DIFF_DISABLED 一致） */
  private async assertEnabled(request: AuthenticatedRequest, workId: string): Promise<void> {
    const enabled = await this.runtimeFlags.isEnabled('PLOT_CHAT_ROOM', {
      authorId: request.author.id,
      workId
    });
    if (!enabled) {
      throw new NotFoundException({ code: CHAT_ROOM_DISABLED, message: '聊天室功能未开启' });
    }
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async createRoom(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Body(new ZodValidationPipe(createChatRoomRequestSchema)) dto: CreateChatRoomRequest
  ) {
    await this.assertEnabled(request, workId);
    const room = await this.chatRoomService.createRoom(request.author.id, workId, dto);
    return ok(request, { room });
  }

  @Get()
  async listRooms(@Req() request: AuthenticatedRequest, @Param('workId') workId: string) {
    await this.assertEnabled(request, workId);
    const { rooms, total } = await this.chatRoomService.listRooms(request.author.id, workId);
    return ok(request, { rooms, total });
  }

  @Get(':roomId')
  async getRoom(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('roomId') roomId: string
  ) {
    await this.assertEnabled(request, workId);
    const room = await this.chatRoomService.getRoom(request.author.id, workId, roomId);
    return ok(request, { room });
  }

  @Delete(':roomId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async deleteRoom(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('roomId') roomId: string
  ) {
    await this.assertEnabled(request, workId);
    await this.chatRoomService.deleteRoom(request.author.id, workId, roomId);
    return ok(request, { id: roomId, deleted: true });
  }

  /** 推衍一步（一步一断：成功后 status=paused，需 continue 续跑） */
  @Post(':roomId/step')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async stepRoom(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('roomId') roomId: string,
    @Body(new ZodValidationPipe(chatRoomStepRequestSchema)) dto: ChatRoomStepRequest
  ) {
    await this.assertEnabled(request, workId);
    const result = await this.chatRoomService.step(request.author.id, workId, roomId, dto);
    return ok(request, result);
  }

  /** 续跑下一步（仅 paused 房间可续跑） */
  @Post(':roomId/continue')
  @HttpCode(HttpStatus.OK)
  @UseGuards(CsrfGuard)
  async continueRoom(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('roomId') roomId: string,
    @Body(new ZodValidationPipe(chatRoomContinueRequestSchema)) dto: ChatRoomContinueRequest
  ) {
    await this.assertEnabled(request, workId);
    const result = await this.chatRoomService.continueRoom(request.author.id, workId, roomId, dto);
    return ok(request, result);
  }

  /** SSE 事件流：snapshot + Last-Event-ID/since 补取 + 实时转发 + 15s 心跳 */
  @Get(':roomId/events')
  async streamRoomEvents(
    @Req() request: AuthenticatedRequest,
    @Param('workId') workId: string,
    @Param('roomId') roomId: string,
    @Query(new ZodValidationPipe(chatRoomEventQuerySchema)) query: ChatRoomEventQuery,
    @Res() response: Response
  ): Promise<void> {
    await this.assertEnabled(request, workId);
    const lastEventId = (request.headers['last-event-id'] as string | undefined) ?? null;
    await this.chatRoomSseService.handleEvents({
      authorId: request.author.id,
      workId,
      roomId,
      request: request as unknown as Request,
      response,
      lastEventId,
      ...(query.since != null ? { since: query.since } : {})
    });
  }
}