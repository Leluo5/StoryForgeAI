import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ChatRoomEntity } from '../database/chat-room.entity';
import { ChatRoomEventEntity } from '../database/chat-room-event.entity';
import { AuthModule } from '../auth/auth.module';
import { ModelModule } from '../model/model.module';
import { RuntimeFlagsModule } from '../runtime-flags/runtime-flags.module';
import { ChatRoomController } from './chat-room.controller';
import { ChatRoomService, CHAT_ROOM_LLM_PROVIDER } from './chat-room.service';
import { ChatRoomSseService, ChatRoomEventBus, CHAT_ROOM_EVENT_BUS } from './chat-room.sse';
import { buildChatRoomLlmProvider, resolveChatRoomLlmFromEnv } from './real-chat-room-llm.provider';

/**
 * F6 聊天室模块（M4-T2）。
 * 房间数据持久化到 PG（chat_rooms / chat_room_events），SSE 复用 ai-task 事件总线模式。
 * 模型 Provider 按 env 装配：有 AI_OPENAI_* 凭据走真实通道，未配置 / 测试环境 / 调用失败回退 Mock。
 * 开关 PLOT_CHAT_ROOM 默认关（剧情规格闭环 T1.3）：关闭时控制器七端点 404，模块装配与 Provider 不变。
 */
@Module({
  imports: [TypeOrmModule.forFeature([ChatRoomEntity, ChatRoomEventEntity]), AuthModule, ModelModule, RuntimeFlagsModule],
  controllers: [ChatRoomController],
  providers: [
    ChatRoomService,
    ChatRoomSseService,
    { provide: CHAT_ROOM_EVENT_BUS, useClass: ChatRoomEventBus },
    // 聊天室模型：B1 按 env 装配（凭据存在→OpenAI 兼容真实 Provider + 失败回退 Mock，缺失/测试→Mock）
    { provide: CHAT_ROOM_LLM_PROVIDER, useFactory: () => buildChatRoomLlmProvider(resolveChatRoomLlmFromEnv()) }
  ],
  exports: [ChatRoomService, ChatRoomSseService, CHAT_ROOM_EVENT_BUS]
})
export class ChatRoomModule {}