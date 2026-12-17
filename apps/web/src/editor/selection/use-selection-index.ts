import { useEffect, useState } from 'react';
import {
  loadSelectionIndex,
  readCachedSelectionIndex,
  type SelectionIndexSnapshot
} from './index-client';

// W22 选区菜单 · 索引加载 hook
// - 首帧同步读本地兜底缓存（避免菜单/工作台等一次网络）；
// - 随后请求服务端覆盖（服务端为主）；失败时保留缓存并把 stale 置 true；
// - 开关关闭时不请求、不读缓存（行为与开启前一致，D12 回滚口径）。

function snapshotFromCache(workId: string): SelectionIndexSnapshot | null {
  const cached = readCachedSelectionIndex(workId);
  if (!cached?.characters && !cached?.knowledge) return null;
  return {
    characters: cached.characters?.characters ?? [],
    knowledge: cached.knowledge?.entries ?? [],
    thresholds: cached.knowledge?.thresholds ?? cached.characters?.thresholds ?? { semantic: 0.6, name: 0.7 },
    stale: true
  };
}

export function useSelectionIndex(workId: string, enabled: boolean): SelectionIndexSnapshot | null {
  const [snapshot, setSnapshot] = useState<SelectionIndexSnapshot | null>(() =>
    enabled ? snapshotFromCache(workId) : null
  );

  useEffect(() => {
    if (!enabled || !workId) {
      setSnapshot(null);
      return undefined;
    }
    let cancelled = false;
    setSnapshot(snapshotFromCache(workId));
    void loadSelectionIndex(workId).then((next) => {
      if (!cancelled) setSnapshot(next);
    });
    return () => {
      cancelled = true;
    };
  }, [workId, enabled]);

  return snapshot;
}
