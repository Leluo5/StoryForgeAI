import { useEffect, useState, type JSX } from 'react';
import type { ChapterDraftOrigin } from '@storyforge/contracts';
import { readFeatureFlag } from './feature-flags';
import { DRAFT_SOURCE_LABEL, draftOriginLabel } from './draft-origin';
import type { DraftOriginClient } from './draft-origin-client';
import { draftOriginClient } from './draft-origin-client';
import './draft-origin.css';

// W25b F5 §2.12 段落来源小标（只读）：显示当前段落来源与版本，点击展开历史链。
// 开关 plot.draftTrace 默认关：关闭时不渲染、不请求。

export interface DraftOriginBadgeProps {
  workId: string;
  chapterId: string;
  /** 当前光标所在段落 pid；为空时不渲染 */
  pid?: string | undefined;
  client?: DraftOriginClient;
}

export function DraftOriginBadge({ workId, chapterId, pid, client = draftOriginClient }: DraftOriginBadgeProps): JSX.Element | null {
  const [enabled] = useState(() => readFeatureFlag('plot.draftTrace'));
  const [current, setCurrent] = useState<ChapterDraftOrigin | undefined>(undefined);
  const [history, setHistory] = useState<ChapterDraftOrigin[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!enabled || !pid) {
      setCurrent(undefined);
      setHistory(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    client
      .list(workId, chapterId, pid)
      .then((result) => {
        if (!cancelled) setCurrent(result.origins.find((item) => item.superseded_at === null));
      })
      .catch(() => {
        if (!cancelled) setCurrent(undefined);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client, enabled, pid, workId, chapterId]);

  if (!enabled || !pid) return null;

  async function toggleHistory(): Promise<void> {
    if (history) {
      setHistory(null);
      return;
    }
    setError('');
    try {
      const result = await client.history(workId, chapterId, pid!);
      setHistory(result.origins);
    } catch {
      setError('历史来源读取失败');
    }
  }

  return (
    <div className="draft-origin-badge" role="status" aria-label="段落来源">
      <span className="draft-origin-badge__label" title="当前段落来源">
        来源：{loading ? '读取中…' : draftOriginLabel(current)}
      </span>
      <button type="button" onClick={() => void toggleHistory()} aria-expanded={history !== null}>
        {history ? '收起历史' : '历史'}
      </button>
      {error ? <span className="draft-origin-badge__error" role="alert">{error}</span> : null}
      {history ? (
        <ul className="draft-origin-badge__history" aria-label="来源历史">
          {history.length === 0 ? <li>暂无来源记录</li> : null}
          {history.map((item) => (
            <li key={item.id}>
              {DRAFT_SOURCE_LABEL[item.source_type]} · v{item.from_version}→v{item.to_version}
              {' · '}
              {new Date(item.created_at).toLocaleString('zh-CN')}
              {item.superseded_at ? '（已被替代）' : ''}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
