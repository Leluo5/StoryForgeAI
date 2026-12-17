import { useEffect, useState, type JSX } from 'react';
import type { RestoreWorkBackupResponse, WorkBackup } from '@storyforge/contracts';
import { Button, Modal, Spinner } from '@storyforge/ui';
import { readFeatureFlag } from '../editor/feature-flags';
import type { WorkBackupClient } from './work-backup-client';
import { workBackupClient } from './work-backup-client';
import './work-backup.css';

// W25b F6 §2.13 作品备份弹窗：生成 / 查看历史 / 签名下载 / dry-run 恢复。
// 开关 work.backup 默认关：关闭时不渲染、不请求；恢复永远先 dry-run 再确认，不覆盖现有作品。

export interface WorkBackupDialogProps {
  workId: string;
  workTitle: string;
  open: boolean;
  onClose: () => void;
  client?: WorkBackupClient;
}

function bytes(size: number): string {
  if (size <= 0) return '—';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function statusLabel(backup: WorkBackup): string {
  return {
    queued: '排队中',
    running: '生成中',
    succeeded: '已完成',
    failed: '失败'
  }[backup.status];
}

export function WorkBackupDialog({ workId, workTitle, open, onClose, client = workBackupClient }: WorkBackupDialogProps): JSX.Element | null {
  const [enabled] = useState(() => readFeatureFlag('work.backup'));
  const [backups, setBackups] = useState<WorkBackup[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState<{ backup: WorkBackup; result: RestoreWorkBackupResponse } | null>(null);

  useEffect(() => {
    if (!enabled || !open) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    client
      .list(workId)
      .then((result) => {
        if (!cancelled) setBackups(result.backups);
      })
      .catch(() => {
        if (!cancelled) setError('备份列表读取失败');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client, enabled, open, workId]);

  if (!enabled) return null;

  async function refresh(): Promise<void> {
    const result = await client.list(workId);
    setBackups(result.backups);
  }

  async function createBackup(): Promise<void> {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await client.create(workId);
      setNotice(result.backup.status === 'succeeded' ? '备份已生成' : '备份生成失败');
      await refresh();
    } catch {
      setError('备份生成失败');
    } finally {
      setBusy(false);
    }
  }

  async function download(backup: WorkBackup): Promise<void> {
    setError('');
    try {
      const result = await client.download(workId, backup.id);
      window.open(result.url, '_blank', 'noopener,noreferrer');
    } catch {
      setError('下载地址获取失败');
    }
  }

  async function dryRun(backup: WorkBackup): Promise<void> {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      setPreview({ backup, result: await client.restore(workId, backup.id, { dryRun: true }) });
    } catch {
      setError('恢复预检失败');
    } finally {
      setBusy(false);
    }
  }

  async function confirmRestore(backup: WorkBackup): Promise<void> {
    setBusy(true);
    setError('');
    try {
      const result = await client.restore(workId, backup.id, { dryRun: false });
      if (result.restored_work_id) {
        setNotice(`已恢复到新作品 ${result.restored_work_id.slice(0, 8)}（原作品不受影响）`);
        setPreview(null);
      } else {
        setNotice('恢复被拒绝：存在冲突，请先处理');
      }
    } catch {
      setError('恢复失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title={`作品备份 · ${workTitle}`}>
      <section className="work-backup" aria-label="作品备份">
        <p className="work-backup__hint">
          备份为 .sfwork 整包（含版本与锚点），与树导出不同；包内不含 prompt、密钥与全局知识库正文，
          跨账号恢复时全局引用会标记为「未恢复」。
        </p>
        <div className="work-backup__actions">
          <Button variant="primary" size="sm" disabled={busy} onClick={() => void createBackup()}>
            {busy ? '处理中…' : '立即备份'}
          </Button>
        </div>
        {error ? <p className="work-backup__error" role="alert">{error}</p> : null}
        {notice ? <p className="work-backup__notice" role="status">{notice}</p> : null}
        {loading ? <Spinner size="sm" label="正在读取备份…" /> : null}
        {!loading && backups.length === 0 ? <p className="work-backup__hint">还没有备份。</p> : null}
        <ul className="work-backup__list" aria-label="备份历史">
          {backups.map((backup) => (
            <li key={backup.id} className="work-backup__item" data-status={backup.status}>
              <div className="work-backup__meta">
                <span>{statusLabel(backup)}</span>
                <span>{new Date(backup.created_at).toLocaleString('zh-CN')}</span>
                <span>{bytes(backup.size_bytes)}</span>
                <span>
                  章 {backup.counts.chapters} · 节点 {backup.counts.nodes} · 锚点 {backup.counts.anchors} · 版本{' '}
                  {backup.counts.versions}
                </span>
              </div>
              {backup.download_ready ? (
                <div className="work-backup__item-actions">
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => void download(backup)}>
                    下载
                  </Button>
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => void dryRun(backup)}>
                    恢复预检
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
        {preview ? (
          <div className="work-backup__preview" role="dialog" aria-label="恢复预检">
            <p>
              预检：章节 {preview.result.counts.chapters} · 节点 {preview.result.counts.nodes} · 锚点 {preview.result.counts.anchors} · 版本{' '}
              {preview.result.counts.versions}
            </p>
            {preview.result.conflicts.length > 0 ? (
              <ul className="work-backup__conflicts">
                {preview.result.conflicts.map((conflict, index) => (
                  <li key={`${conflict.kind}-${index}`}>
                    {conflict.kind}：{conflict.message}
                    {conflict.count !== undefined ? `（${conflict.count}）` : ''}
                  </li>
                ))}
              </ul>
            ) : (
              <p>无冲突；确认后将恢复到新作品，不覆盖现有作品。</p>
            )}
            <div className="work-backup__actions">
              <Button
                variant="primary"
                size="sm"
                disabled={busy || preview.result.conflicts.some((item) => item.kind === 'target_exists')}
                onClick={() => void confirmRestore(preview.backup)}
              >
                确认恢复
              </Button>
              <Button variant="secondary" size="sm" disabled={busy} onClick={() => setPreview(null)}>
                取消
              </Button>
            </div>
          </div>
        ) : null}
      </section>
    </Modal>
  );
}
