import { describe, expect, it } from 'vitest';
import {
  WORK_BACKUP_MAX_BYTES,
  WORK_BACKUP_SCHEMA_VERSION,
  restoreWorkBackupRequestSchema,
  workBackupManifestSchema,
  workBackupSchema
} from './work-backup';

const uuid = () => crypto.randomUUID();

const counts = {
  volumes: 1,
  chapters: 3,
  nodes: 10,
  links: 9,
  anchors: 4,
  versions: 2,
  characters: 5,
  knowledge_entries: 6,
  draft_origins: 7
};

function backup(overrides: Record<string, unknown> = {}) {
  return {
    id: uuid(),
    work_id: uuid(),
    status: 'succeeded',
    schema_version: WORK_BACKUP_SCHEMA_VERSION,
    size_bytes: 1024,
    checksum: 'a'.repeat(64),
    counts,
    error: null,
    created_at: '2026-12-17T08:00:00.000Z',
    expires_at: '2027-01-16T08:00:00.000Z',
    download_ready: true,
    ...overrides
  };
}

describe('work-backup contracts', () => {
  it('备份记录与计数通过', () => {
    expect(workBackupSchema.parse(backup())).toBeTruthy();
  });

  it('状态封闭；失败可带 error', () => {
    expect(workBackupSchema.parse(backup({ status: 'failed', error: { code: 'TOO_LARGE' } }))).toBeTruthy();
    expect(workBackupSchema.safeParse(backup({ status: 'done' })).success).toBe(false);
  });

  it('size_bytes 非负；counts 缺字段拒绝', () => {
    expect(workBackupSchema.safeParse(backup({ size_bytes: -1 })).success).toBe(false);
    expect(workBackupSchema.safeParse(backup({ counts: { chapters: 1 } })).success).toBe(false);
  });

  it('恢复请求默认 dryRun=true，可指定目标作品', () => {
    const parsed = restoreWorkBackupRequestSchema.parse({});
    expect(parsed.dryRun).toBe(true);
    const target = uuid();
    expect(restoreWorkBackupRequestSchema.parse({ targetWorkId: target, dryRun: false })).toMatchObject({
      targetWorkId: target,
      dryRun: false
    });
    expect(restoreWorkBackupRequestSchema.safeParse({ dryRun: 'yes' }).success).toBe(false);
  });

  it('manifest 记录 schema 版本、计数与 checksums', () => {
    const manifest = {
      schema_version: WORK_BACKUP_SCHEMA_VERSION,
      kind: 'work-backup',
      work_id: uuid(),
      work_title: '测试作品',
      created_at: '2026-12-17T08:00:00.000Z',
      counts,
      checksums: { 'data/chapters.ndjson': 'b'.repeat(64) }
    };
    expect(workBackupManifestSchema.parse(manifest)).toBeTruthy();
    expect(workBackupManifestSchema.safeParse({ ...manifest, kind: 'tree-export' }).success).toBe(false);
  });

  it('单包上限为 500MB', () => {
    expect(WORK_BACKUP_MAX_BYTES).toBe(500 * 1024 * 1024);
  });
});
