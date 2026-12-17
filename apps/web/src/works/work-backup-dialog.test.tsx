import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkBackup } from '@storyforge/contracts';
import { WorkBackupDialog } from './work-backup-dialog';
import type { WorkBackupClient } from './work-backup-client';

const workId = '11111111-1111-4111-8111-111111111111';
const backupId = '22222222-2222-4222-8222-222222222222';
const now = new Date().toISOString();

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

function backup(overrides: Partial<WorkBackup> = {}): WorkBackup {
  return {
    id: backupId,
    work_id: workId,
    status: 'succeeded',
    schema_version: '1',
    size_bytes: 2048,
    checksum: 'a'.repeat(64),
    counts,
    error: null,
    created_at: now,
    expires_at: now,
    download_ready: true,
    ...overrides
  };
}

function client(overrides: Partial<WorkBackupClient> = {}): WorkBackupClient {
  return {
    list: vi.fn(async () => ({ backups: [backup()] })),
    create: vi.fn(async () => ({ backup: backup({ id: crypto.randomUUID() }) })),
    download: vi.fn(async () => ({ url: '/api/v1/file', expires_at: now })),
    restore: vi.fn(async () => ({
      dry_run: true,
      counts,
      conflicts: [],
      restored_work_id: null
    })),
    ...overrides
  };
}

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('WorkBackupDialog', () => {
  it('开关关闭时不渲染', () => {
    const api = client();
    render(<WorkBackupDialog workId={workId} workTitle="测试作品" open onClose={() => undefined} client={api} />);
    expect(screen.queryByLabelText('作品备份')).toBeNull();
    expect(api.list).not.toHaveBeenCalled();
  });

  it('展示历史、生成、下载与恢复预检', async () => {
    localStorage.setItem('work.backup', '1');
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    const api = client();
    render(<WorkBackupDialog workId={workId} workTitle="测试作品" open onClose={() => undefined} client={api} />);

    expect(await screen.findByText(/章 3 · 节点 10 · 锚点 4 · 版本 2/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '立即备份' }));
    await waitFor(() => expect(api.create).toHaveBeenCalledWith(workId));
    expect(await screen.findByText('备份已生成')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: '下载' }));
    await waitFor(() => expect(api.download).toHaveBeenCalledWith(workId, backupId));
    expect(openSpy).toHaveBeenCalledWith('/api/v1/file', '_blank', 'noopener,noreferrer');

    fireEvent.click(screen.getByRole('button', { name: '恢复预检' }));
    await waitFor(() => expect(api.restore).toHaveBeenCalledWith(workId, backupId, { dryRun: true }));
    expect(await screen.findByLabelText('恢复预检')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '确认恢复' }));
    await waitFor(() => expect(api.restore).toHaveBeenCalledWith(workId, backupId, { dryRun: false }));
  });

  it('目标作品冲突时禁止确认恢复', async () => {
    localStorage.setItem('work.backup', '1');
    const api = client({
      restore: vi.fn(async () => ({
        dry_run: true,
        counts,
        conflicts: [{ kind: 'target_exists' as const, message: '目标作品已存在' }],
        restored_work_id: null
      }))
    });
    render(<WorkBackupDialog workId={workId} workTitle="测试作品" open onClose={() => undefined} client={api} />);
    await screen.findByRole('button', { name: '恢复预检' });
    fireEvent.click(screen.getByRole('button', { name: '恢复预检' }));
    await screen.findByLabelText('恢复预检');
    expect(screen.getByRole('button', { name: '确认恢复' })).toBeDisabled();
  });
});
