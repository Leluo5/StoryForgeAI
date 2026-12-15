import { useEffect, useState, type JSX } from 'react';
import type { PlotNodeCharacterProgressItem } from '@storyforge/contracts';
import { characterArcClient, type CharacterArcClient } from '../character/character-arc-client';
import { readFeatureFlag } from '../editor/feature-flags';

// M3c-6 T16 节点反查（角色弧光绑定设计 §7.3）：节点详情显示「哪个角色推进了哪个阶段」。
// 只读，不改节点；character.arc 关闭时不渲染、不请求。

export interface PlotNodeCharacterProgressProps {
  workId: string;
  nodeId: string;
  client?: CharacterArcClient;
}

export function PlotNodeCharacterProgress({ workId, nodeId, client = characterArcClient }: PlotNodeCharacterProgressProps): JSX.Element | null {
  const [items, setItems] = useState<PlotNodeCharacterProgressItem[]>([]);
  const [loading, setLoading] = useState(false);
  const enabled = readFeatureFlag('character.arc');

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setLoading(true);
    client
      .getNodeProgress(workId, nodeId)
      .then((result) => {
        if (!cancelled) setItems(result);
      })
      .catch(() => {
        // 弧光服务未就绪时静默降级，不影响节点编辑
        if (!cancelled) setItems([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, client, workId, nodeId]);

  if (!enabled) return null;

  return (
    <section className="plot-node-progress" aria-label="角色推进">
      <h3>角色推进</h3>
      {loading ? <p className="plot-hint">正在加载角色推进…</p> : null}
      {!loading && items.length === 0 ? <p className="plot-hint">该节点还没有绑定弧光阶段的成长事件。</p> : null}
      {items.length > 0 ? (
        <ul className="plot-node-progress__list">
          {items.map((item) => (
            <li key={item.event_id}>
              <strong>{item.character_name}</strong>
              <span>
                {item.stage_position}. {item.stage_name}
              </span>
              <span>{item.event_title}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
