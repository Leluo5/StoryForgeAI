import { useCallback, useEffect, useMemo, useState, type FormEvent, type JSX } from 'react';
import type { PlotFact, PlotFactEvent, PlotFactEventType } from '@storyforge/contracts';
import { characterClient } from '../character/character-client';
import { ApiError } from '../api/client';
import { readFeatureFlag } from '../editor/feature-flags';
import type { PlotFactsClient } from './plot-facts-client';
import { plotFactsClient } from './plot-facts-client';
import { FACT_EVENT_TYPE_LABEL, eventRequiresCharacter, eventTypeLabel } from './plot-facts-shared';

// M3c-6 T08 编辑器「本章信息差」折叠区（设计 §7.3）：
// 列出本章已登记的事实事件，快速追加「读者获知 / 角色获知 / 角色遗忘 / 角色误信 / 角色使用」。
// 只写 plot_fact_events，绝不调用 writer/saveChange（完成标准：不触发章节版本，I-01）。
// 技术方案 §六：同侧栏最多三个折叠区，默认全部收起。

export interface FactCharacter {
  id: string;
  name: string;
}

export interface FactCharacterSource {
  list(workId: string): Promise<FactCharacter[]>;
}

/** 默认角色来源：角色域既有列表接口（活跃角色，单页 200 足够侧栏选择） */
export const plotFactCharacterSource: FactCharacterSource = {
  async list(workId) {
    const result = await characterClient.listCharacters(workId, { limit: 200, status: 'active' });
    return result.items.map((item) => ({ id: item.id, name: item.name }));
  }
};

interface Props {
  workId: string;
  chapterId: string;
  client?: PlotFactsClient;
  characterSource?: FactCharacterSource;
  /** 章节标题（展示用，可选） */
  chapterTitle?: string;
  onNotify?(message: string, kind?: 'error' | 'info'): void;
}

const INITIAL_EVENT_TYPE: PlotFactEventType = 'reader_learn';

export function PlotChapterFacts({
  workId,
  chapterId,
  client = plotFactsClient,
  characterSource = plotFactCharacterSource,
  chapterTitle,
  onNotify
}: Props): JSX.Element | null {
  const [enabled, setEnabled] = useState<boolean>(() => readFeatureFlag('plot.infoGap'));
  const [expanded, setExpanded] = useState(false);
  const [facts, setFacts] = useState<PlotFact[]>([]);
  const [events, setEvents] = useState<PlotFactEvent[]>([]);
  const [characters, setCharacters] = useState<FactCharacter[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [factId, setFactId] = useState('');
  const [eventType, setEventType] = useState<PlotFactEventType>(INITIAL_EVENT_TYPE);
  const [characterId, setCharacterId] = useState('');
  const [note, setNote] = useState('');

  const factTitle = useMemo(() => {
    const map = new Map<string, string>();
    for (const fact of facts) map.set(fact.id, fact.title);
    return map;
  }, [facts]);

  const characterName = useMemo(() => {
    const map = new Map<string, string>();
    for (const character of characters) map.set(character.id, character.name);
    return map;
  }, [characters]);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError('');
    try {
      const [factsResult, eventsResult, characterList] = await Promise.all([
        client.listFacts(workId, { status: 'active' }),
        client.listChapterEvents(workId, chapterId),
        characterSource.list(workId)
      ]);
      setFacts(factsResult.facts);
      setEvents(eventsResult.events);
      setCharacters(characterList);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === 'PLOT_INFO_GAP_DISABLED') {
        setEnabled(false);
        return;
      }
      setError(cause instanceof Error ? cause.message : '本章信息差加载失败');
    } finally {
      setLoading(false);
    }
  }, [client, workId, chapterId, characterSource]);

  useEffect(() => {
    if (!enabled || !expanded) return;
    void load();
  }, [enabled, expanded, load]);

  if (!enabled) return null;

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (busy || !factId) return;
    if (eventRequiresCharacter(eventType) && !characterId) {
      const message = '该事件必须选择角色';
      setError(message);
      onNotify?.(message, 'error');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await client.addEvent(workId, factId, {
        chapter_id: chapterId,
        event_type: eventType,
        ...(eventRequiresCharacter(eventType) ? { character_id: characterId } : {}),
        ...(note.trim() ? { note: note.trim() } : {})
      });
      setNote('');
      onNotify?.('已记录知情事件', 'info');
      await load();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '记录失败';
      setError(message);
      onNotify?.(message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function remove(target: PlotFactEvent): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await client.removeEvent(workId, target.fact_id, target.id);
      onNotify?.('已删除知情事件', 'info');
      await load();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '删除失败';
      setError(message);
      onNotify?.(message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="plot-chapter-facts" aria-label="本章信息差">
      <button
        type="button"
        className="plot-chapter-hooks__toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
      >
        <span>本章信息差</span>
        <span className="plot-chapter-hooks__count">{events.length} 条</span>
        <span aria-hidden="true">{expanded ? '▾' : '▸'}</span>
      </button>

      {expanded ? (
        <div className="plot-chapter-facts__body">
          {chapterTitle ? <p className="plot-hint">{chapterTitle}</p> : null}
          {loading ? <p className="plot-hint" role="status">正在加载本章信息差…</p> : null}
          {error ? <p className="plot-error" role="alert">{error}</p> : null}

          {events.length === 0 && !loading ? (
            <p className="plot-hint">本章还没有知情事件。</p>
          ) : (
            <ul className="fact-chapter-events" aria-label="本章知情事件">
              {events.map((item) => (
                <li key={item.id} className={`fact-event is-${item.event_type}`}>
                  <span className="fact-event__title">{factTitle.get(item.fact_id) ?? '未知事实'}</span>
                  <span className="fact-event__type">{eventTypeLabel(item.event_type)}</span>
                  {item.character_id ? (
                    <span className="fact-event__character">
                      {characterName.get(item.character_id) ?? item.character_id.slice(0, 8)}
                    </span>
                  ) : null}
                  {item.note ? <span className="fact-event__note">{item.note}</span> : null}
                  <button type="button" className="plot-danger" disabled={busy} onClick={() => void remove(item)}>
                    删除
                  </button>
                </li>
              ))}
            </ul>
          )}

          {facts.length === 0 ? (
            <p className="plot-hint">本作品还没有启用的事实，先在作品级「信息差」视图登记。</p>
          ) : (
            <form className="plot-form fact-event-create" onSubmit={(event) => void submit(event)}>
              <label>
                事实
                <select value={factId} onChange={(event) => setFactId(event.target.value)}>
                  <option value="">选择事实</option>
                  {facts.map((fact) => (
                    <option key={fact.id} value={fact.id}>{fact.title}</option>
                  ))}
                </select>
              </label>
              <label>
                事件
                <select
                  value={eventType}
                  onChange={(event) => setEventType(event.target.value as PlotFactEventType)}
                >
                  {(Object.keys(FACT_EVENT_TYPE_LABEL) as PlotFactEventType[]).map((type) => (
                    <option key={type} value={type}>{FACT_EVENT_TYPE_LABEL[type]}</option>
                  ))}
                </select>
              </label>
              {eventRequiresCharacter(eventType) ? (
                <label>
                  角色
                  <select value={characterId} onChange={(event) => setCharacterId(event.target.value)}>
                    <option value="">选择角色</option>
                    {characters.map((character) => (
                      <option key={character.id} value={character.id}>{character.name}</option>
                    ))}
                  </select>
                </label>
              ) : null}
              <label>
                备注（可选）
                <input
                  value={note}
                  maxLength={200}
                  placeholder="例如：从遗物推断出身世"
                  onChange={(event) => setNote(event.target.value)}
                />
              </label>
              <div className="plot-form-actions">
                <button type="submit" disabled={busy || !factId}>记录事件</button>
              </div>
            </form>
          )}
        </div>
      ) : null}
    </section>
  );
}
