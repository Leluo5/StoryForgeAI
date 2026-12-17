import { z } from 'zod';
import {
  restoreWorkBackupRequestSchema,
  restoreWorkBackupResponseSchema,
  workBackupDownloadResponseSchema,
  workBackupListResponseSchema,
  workBackupSchema,
  type RestoreWorkBackupRequest,
  type RestoreWorkBackupResponse,
  type WorkBackup
} from '@storyforge/contracts';
import { apiRequest } from '../api/client';

// W25b F6 §2.13 作品备份前端 API 封装（列表 / 生成 / 签名下载 / 恢复）。
// 开关 work.backup 默认关：后端 404，调用方先判开关。

const part = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

const singleSchema = z.object({ backup: workBackupSchema });

export interface WorkBackupClient {
  list(workId: string): Promise<{ backups: WorkBackup[] }>;
  create(workId: string): Promise<{ backup: WorkBackup }>;
  download(workId: string, backupId: string): Promise<{ url: string; expires_at: string }>;
  restore(
    workId: string,
    backupId: string,
    input?: Partial<RestoreWorkBackupRequest>
  ): Promise<RestoreWorkBackupResponse>;
}

export const workBackupClient: WorkBackupClient = {
  list(workId) {
    return apiRequest(`/api/v1/works/${part(workId)}/backups`, workBackupListResponseSchema);
  },
  create(workId) {
    return apiRequest(`/api/v1/works/${part(workId)}/backups`, singleSchema, json('POST', {}));
  },
  download(workId, backupId) {
    return apiRequest(
      `/api/v1/works/${part(workId)}/backups/${part(backupId)}/download`,
      workBackupDownloadResponseSchema
    );
  },
  restore(workId, backupId, input = {}) {
    return apiRequest(
      `/api/v1/works/${part(workId)}/backups/${part(backupId)}/restore`,
      restoreWorkBackupResponseSchema,
      json('POST', restoreWorkBackupRequestSchema.parse(input))
    );
  }
};
