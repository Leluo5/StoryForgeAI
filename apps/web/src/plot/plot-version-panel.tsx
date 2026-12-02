import { useEffect, useState, type FormEvent, type JSX } from 'react';
import type { PlotVersionDiff } from '@storyforge/contracts';
import { PlotVersionDiffView } from './plot-version-diff';
import { VERSION_CHANGE_LABEL, usePlotStore } from './plot-state';

/** 统一为 `YYYY-MM-DD HH:mm`，避免受运行环境 locale 影响 */
export function formatVersionTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 版本相对上一版的结构变更摘要（diff_summary 只含计数） */
export function versionSummaryText(summary: Record<string, unknown>): string {
  const count = (key: string) => (typeof summary[key] === 'number' ? (summary[key] as number) : 0);
  const items: Array<[number, string]> = [
    [count('added_nodes'), '新增节点'],
    [count('removed_nodes'), '删除节点'],
    [count('modified_nodes'), '修改节点'],
    [count('added_links'), '新增连线'],
    [count('removed_links'), '删除连线']
  ];
  const parts = items.filter(([value]) => value > 0).map(([value, label]) => `${value} 个${label}`);
  return parts.length > 0 ? parts.join(' · ') : '无结构变化';
}

function shortId(id: string): string {
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}

/**
 * 剧情版本面板（02-技术方案 §6.2）：
 * 列表（版本号/时间/类型徽标/备注/差异摘要/创建人）、保存版本、对比、回滚二次确认。
 */
export function PlotVersionPanel(): JSX.Element {
  const store = usePlotStore();
  const { loadVersions } = store;
  const [note, setNote] = useState('');
  const [diff, setDiff] = useState<PlotVersionDiff | null>(null);
  const [diffFor, setDiffFor] = useState<number | null>(null);
  const [pending, setPending] = useState<{ versionNo: number; deletions: number } | null>(null);

  const treeId = store.data.tree?.id;
  useEffect(() => {
    if (!treeId) return;
    void loadVersions();
  }, [treeId, loadVersions]);

  async function submitSave(event: FormEvent): Promise<void> {
    event.preventDefault();
    const ok = await store.saveVersion(note);
    if (ok) setNote('');
  }

  async function toggleDiff(versionNo: number): Promise<void> {
    if (diffFor === versionNo) {
      setDiffFor(null);
      setDiff(null);
      return;
    }
    const next = await store.diffVersion(versionNo);
    if (!next) return;
    setDiff(next);
    setDiffFor(versionNo);
  }

  async function startRollback(versionNo: number): Promise<void> {
    // 先取与当前结构的差异：当前有而目标版本没有的节点，回滚时会被删除
    const current = await store.diffVersion(versionNo);
    if (!current) return;
    setPending({ versionNo, deletions: current.added_nodes.length });
  }

  async function confirmRollback(): Promise<void> {
    if (!pending) return;
    const result = await store.rollbackVersion(pending.versionNo);
    if (!result) return;
    setPending(null);
    setDiff(null);
    setDiffFor(null);
  }

  return (
    <section className="plot-version-panel" aria-label="剧情版本">
      <h3>剧情版本</h3>
      <p className="plot-hint">版本按时间倒序；回滚会按快照重建整树并生成新版本。</p>

      <form className="plot-form" onSubmit={(event) => void submitSave(event)}>
        <label>
          备注（可选）
          <input
            value={note}
            maxLength={200}
            placeholder="例如：确认第三幕结构"
            onChange={(event) => setNote(event.target.value)}
          />
        </label>
        <div className="plot-form-actions">
          <button type="submit" disabled={store.busy || !treeId}>保存版本</button>
        </div>
      </form>

      {store.versionsLoading ? <p className="plot-hint" role="status">正在加载版本…</p> : null}

      {treeId && !store.versionsLoading && store.versions.length === 0 ? (
        <p className="plot-hint">暂无版本，手动保存或完成一次结构变更后自动生成。</p>
      ) : null}

      <ul className="plot-version-list" aria-label="版本列表">
        {store.versions.map((version) => (
          <li key={version.id} className="plot-version-row">
            <div className="plot-version-head">
              <span className="plot-version-no">V{version.version_no}</span>
              <span className={`plot-version-badge is-${version.change_type}`}>
                {VERSION_CHANGE_LABEL[version.change_type]}
              </span>
              <time className="plot-version-time" dateTime={version.created_at}>
                {formatVersionTime(version.created_at)}
              </time>
            </div>
            <p className="plot-version-note">{version.note || '无备注'}</p>
            <p className="plot-version-summary">{versionSummaryText(version.diff_summary)}</p>
            <p className="plot-version-author" title={version.created_by}>创建人 {shortId(version.created_by)}</p>
            <div className="plot-version-actions">
              <button
                type="button"
                disabled={store.busy}
                onClick={() => void toggleDiff(version.version_no)}
              >
                {diffFor === version.version_no ? '收起对比' : '对比'}
              </button>
              <button
                type="button"
                className="plot-danger"
                disabled={store.busy}
                onClick={() => void startRollback(version.version_no)}
              >
                回滚
              </button>
            </div>
            {diffFor === version.version_no && diff ? <PlotVersionDiffView diff={diff} /> : null}
          </li>
        ))}
      </ul>

      {pending ? (
        <div className="plot-confirm" role="alertdialog" aria-label="确认回滚版本">
          <p>
            回滚到版本 V{pending.versionNo} 将删除 {pending.deletions} 个节点及其关联锚点，并自动保存当前结构后再生成新版本。确认继续？
          </p>
          <div className="plot-form-actions">
            <button type="button" className="plot-danger" disabled={store.busy} onClick={() => void confirmRollback()}>
              确认回滚
            </button>
            <button type="button" disabled={store.busy} onClick={() => setPending(null)}>取消</button>
          </div>
        </div>
      ) : null}

      {store.error ? <p className="plot-error" role="alert">{store.error}</p> : null}
      {store.notice ? <p className="plot-notice" role="status">{store.notice}</p> : null}
    </section>
  );
}
