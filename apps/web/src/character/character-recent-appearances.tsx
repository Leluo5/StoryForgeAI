// W20 T04 · 角色卡「最近出场」（右侧面板强化设计 §四）
// 权威数据源固定为 chapter_character_appearances，不读编辑器内临时标记。

import { useEffect, useState, type JSX } from 'react';
import type { CharacterRecentAppearance } from '@storyforge/contracts';
import { characterAppearanceClient, type CharacterAppearanceClient } from './character-appearance-client';

const SOURCE_LABELS: Record<string, string> = { manual: '手动', roleMark: '标记', anchor: '锚点' };

interface Props {
  workId: string;
  characterId: string;
  onOpenChapter?: ((chapterId: string, characterId: string) => void) | undefined;
  client?: CharacterAppearanceClient;
}

export function CharacterRecentAppearances({ workId, characterId, onOpenChapter, client = characterAppearanceClient }: Props): JSX.Element {
  const [items, setItems] = useState<CharacterRecentAppearance[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setError('');
    client.recent(workId, characterId)
      .then((result) => { if (!cancelled) setItems(result.items); })
      .catch(() => { if (!cancelled) { setItems([]); setError('最近出场暂不可用'); } });
    return () => { cancelled = true; };
  }, [characterId, client, workId]);

  return (
    <section className="character-recent" aria-label="最近出场">
      <h4 className="character-recent__title">最近出场</h4>
      {error ? <p role="alert">{error}</p> : null}
      {!error && items.length === 0 ? <p className="character-recent__empty">还没有出场记录</p> : null}
      {items.length > 0 ? (
        <ul className="character-recent__list">
          {items.map((item) => (
            <li key={item.chapter_id}>
              <button type="button" onClick={() => onOpenChapter?.(item.chapter_id, characterId)}>
                {item.chapter_title}
              </button>
              <span className="character-recent__source">{SOURCE_LABELS[item.source] ?? item.source}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
