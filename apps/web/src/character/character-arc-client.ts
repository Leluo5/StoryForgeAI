import { z } from 'zod';
import {
  characterArcSchema,
  characterArcCheckupResponseSchema,
  characterArcDetailResponseSchema,
  createCharacterArcRequestSchema,
  plotNodeCharacterProgressResponseSchema,
  replaceCharacterArcStagesRequestSchema,
  updateCharacterArcRequestSchema,
  type CharacterArc,
  type CharacterArcCheckupResponse,
  type CharacterArcDetailResponse,
  type PlotNodeCharacterProgressItem
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

// M3c-6 T16 角色弧光 API 封装（角色弧光绑定设计 §5.2 七端点）：
// 列表 / 新建 / 详情 / 改名归档 / 替换阶段 / 体检 / 节点反查。
// 写操作只改弧光、阶段与成长事件绑定，不触碰章节版本。

const part = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });
const root = '/api/v1/works';

const arcListResultSchema = z.array(characterArcSchema);
const nodeProgressResultSchema = plotNodeCharacterProgressResponseSchema;

export interface CharacterArcClient {
  listArcs(workId: string, characterId: string): Promise<CharacterArc[]>;
  createArc(
    workId: string,
    characterId: string,
    input: z.input<typeof createCharacterArcRequestSchema>
  ): Promise<CharacterArc>;
  getArc(workId: string, arcId: string): Promise<CharacterArcDetailResponse>;
  updateArc(
    workId: string,
    arcId: string,
    input: z.input<typeof updateCharacterArcRequestSchema>
  ): Promise<CharacterArc>;
  replaceStages(
    workId: string,
    arcId: string,
    input: z.input<typeof replaceCharacterArcStagesRequestSchema>
  ): Promise<CharacterArcDetailResponse>;
  checkup(workId: string, characterId?: string): Promise<CharacterArcCheckupResponse>;
  getNodeProgress(workId: string, nodeId: string): Promise<PlotNodeCharacterProgressItem[]>;
}

export const characterArcClient: CharacterArcClient = {
  listArcs(workId, characterId) {
    return apiRequest(
      `${root}/${part(workId)}/characters/${part(characterId)}/arcs`,
      arcListResultSchema
    );
  },
  createArc(workId, characterId, input) {
    return apiRequest(
      `${root}/${part(workId)}/characters/${part(characterId)}/arcs`,
      characterArcSchema,
      json('POST', createCharacterArcRequestSchema.parse(input))
    );
  },
  getArc(workId, arcId) {
    return apiRequest(
      `${root}/${part(workId)}/character-arcs/${part(arcId)}`,
      characterArcDetailResponseSchema
    );
  },
  updateArc(workId, arcId, input) {
    return apiRequest(
      `${root}/${part(workId)}/character-arcs/${part(arcId)}`,
      characterArcSchema,
      json('PATCH', updateCharacterArcRequestSchema.parse(input))
    );
  },
  replaceStages(workId, arcId, input) {
    return apiRequest(
      `${root}/${part(workId)}/character-arcs/${part(arcId)}/stages`,
      characterArcDetailResponseSchema,
      json('PUT', replaceCharacterArcStagesRequestSchema.parse(input))
    );
  },
  checkup(workId, characterId) {
    const query = characterId ? `?character_id=${part(characterId)}` : '';
    return apiRequest(
      `${root}/${part(workId)}/character-arcs/checkup${query}`,
      characterArcCheckupResponseSchema
    );
  },
  getNodeProgress(workId, nodeId) {
    return apiRequest(
      `${root}/${part(workId)}/plot-tree/nodes/${part(nodeId)}/character-progress`,
      nodeProgressResultSchema
    ).then((result) => result.items);
  }
};
