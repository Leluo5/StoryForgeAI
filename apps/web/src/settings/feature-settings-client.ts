import {
  featureSettingsSnapshotSchema,
  updateFeatureSettingsRequestSchema,
  type FeatureSettingsSnapshot,
  type UpdateFeatureSettingsRequest
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

const root = '/api/v1/feature-settings';

// ───────────────────────────── 功能设置（W28 T04/T05 接口） ─────────────────────────────
// GET/PUT/DELETE 均返回同一份快照（categories + values + overrides），前端不内置第二份清单。

export function getFeatureSettings(): Promise<FeatureSettingsSnapshot> {
  return apiRequest(root, featureSettingsSnapshotSchema);
}

/** 提交覆盖值；advanced=true 表示已通过高风险二次确认（服务端只做记录语义） */
export function updateFeatureSettings(input: UpdateFeatureSettingsRequest): Promise<FeatureSettingsSnapshot> {
  return apiRequest(root, featureSettingsSnapshotSchema, {
    method: 'PUT',
    body: JSON.stringify(updateFeatureSettingsRequestSchema.parse(input))
  });
}

/** 删除单项覆盖回默认；幂等 */
export function resetFeatureSetting(key: string): Promise<FeatureSettingsSnapshot> {
  return apiRequest(`${root}/${encodeURIComponent(key)}`, featureSettingsSnapshotSchema, {
    method: 'DELETE'
  });
}

export type { FeatureSettingsSnapshot, UpdateFeatureSettingsRequest };
