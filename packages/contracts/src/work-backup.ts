import { z } from 'zod';

// W25b F6 §2.13 作品备份：`.sfwork` 整包（manifest + ndjson），与树导出 v2 不互相替代。
// 安全边界：包内不含 prompt / 凭据 / 密钥 / 全局知识库正文。

const id = z.string().uuid();
const timestamp = z.string().datetime();

export const WORK_BACKUP_SCHEMA_VERSION = '1';
export const WORK_BACKUP_MAX_BYTES = 500 * 1024 * 1024;
export const WORK_BACKUP_RETENTION_COUNT = 3;
export const WORK_BACKUP_RETENTION_DAYS = 30;
export const WORK_BACKUP_DOWNLOAD_TTL_SECONDS = 600;

export const WORK_BACKUP_STATUSES = ['queued', 'running', 'succeeded', 'failed'] as const;
export const workBackupStatusSchema = z.enum(WORK_BACKUP_STATUSES);

export const workBackupCountsSchema = z.object({
  volumes: z.number().int().nonnegative(),
  chapters: z.number().int().nonnegative(),
  nodes: z.number().int().nonnegative(),
  links: z.number().int().nonnegative(),
  anchors: z.number().int().nonnegative(),
  versions: z.number().int().nonnegative(),
  characters: z.number().int().nonnegative(),
  knowledge_entries: z.number().int().nonnegative(),
  draft_origins: z.number().int().nonnegative()
});

export const workBackupSchema = z.object({
  id,
  work_id: id,
  status: workBackupStatusSchema,
  schema_version: z.string().max(16),
  size_bytes: z.number().int().nonnegative(),
  checksum: z.string().max(64),
  counts: workBackupCountsSchema,
  error: z.record(z.unknown()).nullable(),
  created_at: timestamp,
  expires_at: timestamp,
  // 产物可下载时才为 true；不暴露 file_key
  download_ready: z.boolean()
});

export const workBackupListResponseSchema = z.object({
  backups: z.array(workBackupSchema)
});

export const workBackupDownloadResponseSchema = z.object({
  url: z.string().min(1),
  expires_at: timestamp
});

export const restoreWorkBackupRequestSchema = z.object({
  // 默认恢复到新作品（不传则生成）；不覆盖现有作品
  targetWorkId: id.optional(),
  dryRun: z.boolean().default(true)
});

export const restoreWorkBackupConflictSchema = z.object({
  kind: z.enum(['target_exists', 'checksum_mismatch', 'manifest_missing', 'anchor_pid_missing']),
  message: z.string().max(200),
  count: z.number().int().nonnegative().optional()
});

export const restoreWorkBackupResponseSchema = z.object({
  dry_run: z.boolean(),
  counts: workBackupCountsSchema,
  conflicts: z.array(restoreWorkBackupConflictSchema),
  restored_work_id: id.nullable()
});

export const workBackupManifestSchema = z.object({
  schema_version: z.string().max(16),
  kind: z.literal('work-backup'),
  work_id: id,
  work_title: z.string().max(120),
  created_at: timestamp,
  counts: workBackupCountsSchema,
  checksums: z.record(z.string())
});

export type WorkBackupStatus = z.infer<typeof workBackupStatusSchema>;
export type WorkBackupCounts = z.infer<typeof workBackupCountsSchema>;
export type WorkBackup = z.infer<typeof workBackupSchema>;
export type RestoreWorkBackupRequest = z.infer<typeof restoreWorkBackupRequestSchema>;
export type RestoreWorkBackupResponse = z.infer<typeof restoreWorkBackupResponseSchema>;
export type WorkBackupManifest = z.infer<typeof workBackupManifestSchema>;
