// W20 T04 · 角色最近出场客户端（权威数据源：chapter_character_appearances）

import { characterRecentAppearancesSchema, type CharacterRecentAppearances } from '@storyforge/contracts';
import { apiRequest } from '../api/client';

export interface CharacterAppearanceClient {
  recent(workId: string, characterId: string): Promise<CharacterRecentAppearances>;
}

export const characterAppearanceClient: CharacterAppearanceClient = {
  recent(workId, characterId) {
    return apiRequest(
      `/api/v1/works/${workId}/characters/${characterId}/appearances`,
      characterRecentAppearancesSchema,
      { method: 'GET' }
    );
  }
};
