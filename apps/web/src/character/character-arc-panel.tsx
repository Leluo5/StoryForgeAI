import { useCallback, useEffect, useState, type JSX } from 'react';
import type {
  CharacterArc,
  CharacterArcCheckupResponse,
  CharacterArcDetailResponse,
  CharacterArcStage
} from '@storyforge/contracts';
import { characterArcClient, type CharacterArcClient } from './character-arc-client';
import { characterClient, type CharacterClient } from './character-client';
import { characterErrorMessage } from './character-state';
import './character-arc-panel.css';

// M3c-6 T16 角色弧光看板（角色弧光绑定设计 §7.1 / §7.4）：
// - 每角色一条 active 弧光；默认五阶段；可改名、归档、增删阶段（3–7）
// - 阶段看板按 position 排列，展示绑定到该阶段的成长事件
// - 移动事件只写 growth_events.arc_stage_id，不触碰章节版本
// - 体检只读展示 A-01–A-05，按问题跳阶段
// 未建弧光时给出新建入口（默认名称「主弧光」）。

export interface CharacterArcPanelProps {
  workId: string;
  characterId: string;
  client?: CharacterArcClient;
  growthClient?: CharacterClient;
}

function stageLabel(stage: CharacterArcStage): string {
  return `${stage.position}. ${stage.name}`;
}

function shortId(value: string): string {
  return value.slice(0, 8);
}

export function CharacterArcPanel(props: CharacterArcPanelProps): JSX.Element {
  const { workId, characterId, client = characterArcClient, growthClient = characterClient } = props;
  const [arcs, setArcs] = useState<CharacterArc[]>([]);
  const [detail, setDetail] = useState<CharacterArcDetailResponse | null>(null);
  const [checkup, setCheckup] = useState<CharacterArcCheckupResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [nameDraft, setNameDraft] = useState('');
  const [descriptionDraft, setDescriptionDraft] = useState('');
  const [newStageName, setNewStageName] = useState('');

  const activeArc = arcs.find((arc) => arc.status === 'active') ?? null;

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const list = await client.listArcs(workId, characterId);
      setArcs(list);
      const active = list.find((arc) => arc.status === 'active');
      if (!active) {
        setDetail(null);
        setCheckup(null);
        return;
      }
      const [nextDetail, nextCheckup] = await Promise.all([
        client.getArc(workId, active.id),
        client.checkup(workId, characterId)
      ]);
      setDetail(nextDetail);
      setCheckup(nextCheckup);
      setNameDraft(nextDetail.arc.name);
      setDescriptionDraft(nextDetail.arc.description);
    } catch (cause) {
      setError(characterErrorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [client, workId, characterId]);

  useEffect(() => {
    void load();
  }, [load]);

  const createArc = useCallback(async () => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await client.createArc(workId, characterId, { name: '主弧光', description: '' });
      setNotice('已创建主弧光，默认五阶段');
      await load();
    } catch (cause) {
      setError(characterErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }, [client, workId, characterId, load]);

  const saveMeta = useCallback(async () => {
    if (!activeArc) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await client.updateArc(workId, activeArc.id, {
        name: nameDraft.trim(),
        description: descriptionDraft
      });
      setNotice('已保存弧光名称与说明');
      await load();
    } catch (cause) {
      setError(characterErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }, [client, workId, activeArc, nameDraft, descriptionDraft, load]);

  const archiveArc = useCallback(async () => {
    if (!activeArc) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await client.updateArc(workId, activeArc.id, { status: 'archived' });
      setNotice('弧光已归档，阶段绑定已解绑，阶段保留供审计');
      await load();
    } catch (cause) {
      setError(characterErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }, [client, workId, activeArc, load]);

  const replaceStages = useCallback(
    async (stages: Array<{ id?: string; name: string; description: string }>, success: string) => {
      if (!activeArc) return;
      setBusy(true);
      setError('');
      setNotice('');
      try {
        await client.replaceStages(workId, activeArc.id, { stages });
        setNotice(success);
        await load();
      } catch (cause) {
        setError(characterErrorMessage(cause));
      } finally {
        setBusy(false);
      }
    },
    [client, workId, activeArc, load]
  );

  const addStage = useCallback(() => {
    if (!detail || detail.arc.stages.length >= 7) return;
    const name = newStageName.trim() || `阶段 ${detail.arc.stages.length + 1}`;
    const stages: Array<{ id?: string; name: string; description: string }> = detail.arc.stages.map((stage) => ({
      id: stage.id,
      name: stage.name,
      description: stage.description
    }));
    stages.push({ name, description: '' });
    void replaceStages(stages, `已新增阶段「${name}」`);
    setNewStageName('');
  }, [detail, newStageName, replaceStages]);

  const removeStage = useCallback(
    (stage: CharacterArcStage) => {
      if (!detail || detail.arc.stages.length <= 3) return;
      void replaceStages(
        detail.arc.stages
          .filter((item) => item.id !== stage.id)
          .map((item) => ({ id: item.id, name: item.name, description: item.description })),
        `已删除阶段「${stage.name}」`
      );
    },
    [detail, replaceStages]
  );

  const moveEvent = useCallback(
    async (eventId: string, stageId: string) => {
      setBusy(true);
      setError('');
      setNotice('');
      try {
        await growthClient.updateGrowthEvent(workId, characterId, eventId, { arc_stage_id: stageId });
        setNotice('已调整成长事件的弧光阶段');
        await load();
      } catch (cause) {
        setError(characterErrorMessage(cause));
      } finally {
        setBusy(false);
      }
    },
    [growthClient, workId, characterId, load]
  );

  return (
    <section className="character-arc-panel" aria-label="角色弧光">
      <header className="character-arc-panel__header">
        <h2 className="character-arc-panel__title">弧光</h2>
        <p className="character-arc-panel__hint">每角色一条主弧光，默认五阶段；成长事件可标注推进了哪个阶段。</p>
      </header>

      {loading ? (
        <p className="character-arc-panel__status" role="status">
          正在加载弧光…
        </p>
      ) : null}
      {error ? (
        <p className="character-arc-panel__error" role="alert">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="character-arc-panel__notice" role="status">
          {notice}
        </p>
      ) : null}

      {!loading && !activeArc ? (
        <div className="character-arc-panel__empty">
          <p role="status">该角色还没有 active 弧光，创建后按默认五阶段开始绑定成长事件。</p>
          <button type="button" onClick={() => void createArc()} disabled={busy}>
            新建主弧光
          </button>
        </div>
      ) : null}

      {activeArc && detail ? (
        <>
          <form
            className="character-arc-meta"
            aria-label="弧光名称与说明"
            onSubmit={(submitEvent) => {
              submitEvent.preventDefault();
              void saveMeta();
            }}
          >
            <label>
              名称
              <input
                value={nameDraft}
                maxLength={80}
                onChange={(changeEvent) => setNameDraft(changeEvent.target.value)}
              />
            </label>
            <label>
              说明
              <textarea
                value={descriptionDraft}
                maxLength={500}
                rows={2}
                onChange={(changeEvent) => setDescriptionDraft(changeEvent.target.value)}
              />
            </label>
            <div className="character-arc-meta__actions">
              <button type="submit" disabled={busy || !nameDraft.trim()}>
                保存
              </button>
              <button type="button" onClick={() => void archiveArc()} disabled={busy}>
                归档弧光
              </button>
            </div>
          </form>

          <ol className="character-arc-board" aria-label="弧光阶段看板">
            {detail.arc.stages.map((stage) => {
              const events = detail.events.filter((event) => event.arc_stage_id === stage.id);
              return (
                <li key={stage.id} className="character-arc-stage" data-stage-id={stage.id}>
                  <header className="character-arc-stage__head">
                    <h3>{stageLabel(stage)}</h3>
                    <button
                      type="button"
                      onClick={() => removeStage(stage)}
                      disabled={busy || detail.arc.stages.length <= 3}
                      title={detail.arc.stages.length <= 3 ? '至少保留 3 个阶段' : '删除阶段'}
                    >
                      删除阶段
                    </button>
                  </header>
                  {stage.description ? <p className="character-arc-stage__desc">{stage.description}</p> : null}
                  {events.length === 0 ? (
                    <p className="character-arc-stage__empty">暂无推进事件</p>
                  ) : (
                    <ul className="character-arc-stage__events" aria-label={`${stage.name} 的推进事件`}>
                      {events.map((event) => (
                        <li key={event.id} data-event-id={event.id}>
                          <span className="character-arc-event__title">{event.title}</span>
                          <span className="character-arc-event__meta">
                            {event.chapter_id ? `章节 ${shortId(event.chapter_id)}` : '未落点'}
                          </span>
                          <label className="character-arc-event__move">
                            移到
                            <select
                              aria-label={`移动事件 ${event.title}`}
                              value={stage.id}
                              disabled={busy}
                              onChange={(changeEvent) => {
                                const next = changeEvent.target.value;
                                if (next && next !== stage.id) void moveEvent(event.id, next);
                              }}
                            >
                              {detail.arc.stages.map((option) => (
                                <option key={option.id} value={option.id}>
                                  {stageLabel(option)}
                                </option>
                              ))}
                            </select>
                          </label>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ol>

          <div className="character-arc-stage-add">
            <label>
              新阶段名称
              <input
                value={newStageName}
                maxLength={40}
                onChange={(changeEvent) => setNewStageName(changeEvent.target.value)}
              />
            </label>
            <button
              type="button"
              onClick={addStage}
              disabled={busy || detail.arc.stages.length >= 7}
              title={detail.arc.stages.length >= 7 ? '最多 7 个阶段' : '新增阶段'}
            >
              新增阶段
            </button>
          </div>
        </>
      ) : null}

      {checkup ? (
        <section className="character-arc-checkup" aria-label="弧光体检">
          <h3>弧光体检</h3>
          <p className="character-arc-checkup__summary" role="status">
            共 {checkup.summary.total} 项：错误 {checkup.summary.errors}、警告 {checkup.summary.warnings}、提示{' '}
            {checkup.summary.infos}
          </p>
          {checkup.issues.length === 0 ? (
            <p className="character-arc-checkup__empty">没有发现弧光问题。</p>
          ) : (
            <ul className="character-arc-checkup__list">
              {checkup.issues.map((issue, index) => (
                <li key={`${issue.code}-${issue.stage_id ?? 'none'}-${issue.event_id ?? 'none'}-${index}`}>
                  <span className={`character-arc-checkup__code is-${issue.severity}`}>{issue.code}</span>
                  <span>{issue.message}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </section>
  );
}
