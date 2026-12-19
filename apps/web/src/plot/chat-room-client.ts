import { z } from 'zod';
import {
  chatRoomContinueRequestSchema,
  chatRoomResponseSchema,
  chatRoomStepRequestSchema,
  chatRoomStepResponseSchema,
  createChatRoomRequestSchema,
  createChatRoomResponseSchema,
  listChatRoomsResponseSchema,
  type ChatRoom,
  type ChatRoomEvent,
  type ChatRoomSummary
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

// F6 剧情推衍聊天室前端 API 封装（M4-T2 新栈端点 works/:workId/chat-rooms）。
// 房间模型由服务端权威：一步一断（step 后 status=paused），续跑只走 continue。

const part = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
const root = (workId: string): string => `/api/v1/works/${part(workId)}/chat-rooms`;

const deleteResultSchema = z.object({ id: z.string().uuid(), deleted: z.boolean() });

export type ChatRoomStepResult = { room: ChatRoom; event: ChatRoomEvent };

export interface ChatRoomClient {
  listRooms(workId: string): Promise<{ rooms: ChatRoomSummary[]; total: number }>;
  createRoom(workId: string, input: z.input<typeof createChatRoomRequestSchema>): Promise<{ room: ChatRoom }>;
  getRoom(workId: string, roomId: string): Promise<{ room: ChatRoom }>;
  deleteRoom(workId: string, roomId: string): Promise<{ id: string; deleted: boolean }>;
  /** 推衍一步：idle / running 可用，成功后房间回到 paused */
  step(workId: string, roomId: string, input?: z.input<typeof chatRoomStepRequestSchema>): Promise<ChatRoomStepResult>;
  /** 续跑下一步：仅 paused 房间可用 */
  continueRoom(
    workId: string,
    roomId: string,
    input?: z.input<typeof chatRoomContinueRequestSchema>
  ): Promise<ChatRoomStepResult>;
}

export const chatRoomClient: ChatRoomClient = {
  listRooms(workId) {
    return apiRequest(root(workId), listChatRoomsResponseSchema);
  },
  createRoom(workId, input) {
    return apiRequest(
      root(workId),
      createChatRoomResponseSchema,
      json('POST', createChatRoomRequestSchema.parse(input))
    );
  },
  getRoom(workId, roomId) {
    return apiRequest(`${root(workId)}/${part(roomId)}`, chatRoomResponseSchema);
  },
  deleteRoom(workId, roomId) {
    return apiRequest(`${root(workId)}/${part(roomId)}`, deleteResultSchema, { method: 'DELETE' });
  },
  step(workId, roomId, input) {
    return apiRequest(
      `${root(workId)}/${part(roomId)}/step`,
      chatRoomStepResponseSchema,
      json('POST', chatRoomStepRequestSchema.parse(input ?? {}))
    );
  },
  continueRoom(workId, roomId, input) {
    return apiRequest(
      `${root(workId)}/${part(roomId)}/continue`,
      chatRoomStepResponseSchema,
      json('POST', chatRoomContinueRequestSchema.parse(input ?? {}))
    );
  }
};
