import { useCallback, useEffect, useState, type FormEvent, type JSX } from 'react';
import { CHAT_ROOM_MAX_PER_WORK, type ChatRoom, type ChatRoomStatus, type ChatRoomSummary } from '@storyforge/contracts';
import { plotErrorMessage } from './plot-state';
import { chatRoomClient, type ChatRoomClient } from './chat-room-client';

// F6 剧情推衍聊天室（新栈 works/:workId/chat-rooms）：
// - 会话列表与新建（单作品容量上限 10，room_key 由客户端幂等键生成）；
// - 一步一断：idle/running → step，paused → continue，成功后统一回到 paused；
// - 消息流来自 room.history，请求期间显示「生成中」，失败给出可重试的提示。

const STATUS_LABEL: Record<ChatRoomStatus, string> = {
  idle: '待开始',
  running: '生成中',
  paused: '待继续',
  done: '已结束',
  failed: '失败'
};

interface Props {
  workId: string;
  client?: ChatRoomClient;
}

/** 失败后允许原地重试的动作（不重放已成功的请求） */
type RetryAction =
  | { kind: 'list' }
  | { kind: 'open'; roomId: string }
  | { kind: 'advance'; roomId: string; action: 'step' | 'continue' };

function newRoomKey(): string {
  return `room-${crypto.randomUUID()}`;
}

export function ChatRoomPanel({ workId, client = chatRoomClient }: Props): JSX.Element {
  const [rooms, setRooms] = useState<ChatRoomSummary[]>([]);
  const [room, setRoom] = useState<ChatRoom | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [creating, setCreating] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [listError, setListError] = useState('');
  const [sessionError, setSessionError] = useState('');
  const [advanceError, setAdvanceError] = useState('');
  const [notice, setNotice] = useState('');
  const [retry, setRetry] = useState<RetryAction | null>(null);

  const loadRooms = useCallback(async () => {
    setListLoading(true);
    setListError('');
    setRetry(null);
    try {
      const result = await client.listRooms(workId);
      setRooms(result.rooms);
    } catch (cause) {
      setListError(plotErrorMessage(cause));
      setRetry({ kind: 'list' });
    } finally {
      setListLoading(false);
    }
  }, [client, workId]);

  const openRoom = useCallback(async (roomId: string) => {
    setSessionLoading(true);
    setRoom(null);
    setSessionError('');
    setAdvanceError('');
    setNotice('');
    setRetry(null);
    try {
      const result = await client.getRoom(workId, roomId);
      setRoom(result.room);
    } catch (cause) {
      setSessionError(plotErrorMessage(cause));
      setRetry({ kind: 'open', roomId });
    } finally {
      setSessionLoading(false);
    }
  }, [client, workId]);

  useEffect(() => {
    void loadRooms();
  }, [loadRooms]);

  async function create(event: FormEvent): Promise<void> {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    setListError('');
    setSessionError('');
    setAdvanceError('');
    setNotice('');
    try {
      // room_key 作客户端幂等键：重试同一会话不会重复建房间
      const result = await client.createRoom(workId, { name: trimmed, room_key: newRoomKey() });
      setRoom(result.room);
      setName('');
      setPrompt('');
      setNotice(`会话「${result.room.name}」已创建，填写推衍要求后开始第 1 步`);
      await loadRooms();
    } catch (cause) {
      setListError(plotErrorMessage(cause));
    } finally {
      setCreating(false);
    }
  }

  /** step / continue 共用：成功后房间回到 paused，列表摘要同步刷新 */
  async function advance(roomId: string, kind: 'step' | 'continue'): Promise<void> {
    setGenerating(true);
    setAdvanceError('');
    setNotice('');
    setRetry(null);
    try {
      const input = prompt.trim() ? { prompt: prompt.trim() } : {};
      const result = kind === 'step'
        ? await client.step(workId, roomId, input)
        : await client.continueRoom(workId, roomId, input);
      setRoom(result.room);
      setPrompt('');
      setNotice(`第 ${result.room.step_index} 步已生成，已暂停；可继续推衍或新建会话`);
      await loadRooms();
    } catch (cause) {
      setAdvanceError(plotErrorMessage(cause));
      setRetry({ kind: 'advance', roomId, action: kind });
    } finally {
      setGenerating(false);
    }
  }

  async function remove(roomId: string): Promise<void> {
    setConfirmRemove(null);
    setListError('');
    try {
      await client.deleteRoom(workId, roomId);
      if (room?.id === roomId) {
        setRoom(null);
        setPrompt('');
      }
      setNotice('会话已删除');
      await loadRooms();
    } catch (cause) {
      setListError(plotErrorMessage(cause));
    }
  }

  function retryFailed(): void {
    if (!retry) return;
    if (retry.kind === 'list') void loadRooms();
    else if (retry.kind === 'open') void openRoom(retry.roomId);
    else void advance(retry.roomId, retry.action);
  }

  const atLimit = rooms.length >= CHAT_ROOM_MAX_PER_WORK;
  const status = room?.status ?? null;
  const canAdvance = status === 'idle' || status === 'running' || status === 'paused';
  const advanceLabel = status === 'paused' ? '继续推衍' : '发起推衍';
  const advancedHint = status === 'done'
    ? '会话已结束，可新建会话继续推衍。'
    : status === 'failed'
      ? '会话状态为失败，可新建会话重新开始。'
      : '';

  return (
    <section className="chat-room" aria-label="剧情推衍聊天室">
      <h3>剧情推衍聊天室</h3>
      <p className="plot-hint">
        设定会话后逐步推衍；每步生成后自动暂停，确认无误再继续。同一作品最多 {CHAT_ROOM_MAX_PER_WORK} 个会话。
      </p>

      <form className="plot-form" onSubmit={(event) => void create(event)}>
        <label>
          会话名称
          <input
            aria-label="会话名称"
            value={name}
            maxLength={120}
            disabled={creating || atLimit}
            onChange={(event) => setName(event.target.value)}
            required
          />
        </label>
        <div className="plot-form-actions">
          <button type="submit" disabled={creating || atLimit || !name.trim()}>新建会话</button>
          <button type="button" disabled={listLoading} onClick={() => void loadRooms()}>刷新列表</button>
        </div>
        {atLimit ? <p className="plot-hint">已达 {CHAT_ROOM_MAX_PER_WORK} 个会话上限，先删除不再使用的会话。</p> : null}
      </form>

      {listError ? (
        <div className="plot-error" role="alert">
          <span>{listError}</span>
          {retry?.kind === 'list' ? <button type="button" onClick={retryFailed}>重试</button> : null}
        </div>
      ) : null}
      {listLoading ? <p className="plot-hint" role="status">正在加载会话列表…</p> : null}

      <ul className="chat-room-list" aria-label="会话列表">
        {rooms.map((item) => (
          <li key={item.id} className={room?.id === item.id ? 'is-active' : ''}>
            <button
              type="button"
              className="chat-room-open"
              aria-pressed={room?.id === item.id}
              onClick={() => void openRoom(item.id)}
            >
              <span className="chat-room-name">{item.name}</span>
              <span className="chat-room-meta">{STATUS_LABEL[item.status]} · {item.step_index} 步</span>
            </button>
            {confirmRemove === item.id ? (
              <span className="plot-form-actions">
                <button type="button" className="plot-danger" onClick={() => void remove(item.id)}>确认删除</button>
                <button type="button" onClick={() => setConfirmRemove(null)}>取消</button>
              </span>
            ) : (
              <button
                type="button"
                aria-label={`删除会话 ${item.name}`}
                disabled={generating}
                onClick={() => setConfirmRemove(item.id)}
              >
                删除
              </button>
            )}
          </li>
        ))}
      </ul>
      {!listLoading && rooms.length === 0 && !listError ? (
        <p className="plot-hint">还没有会话；先新建一个会话再开始推衍。</p>
      ) : null}

      {sessionError ? (
        <div className="plot-error" role="alert">
          <span>{sessionError}</span>
          {retry?.kind === 'open' ? <button type="button" onClick={retryFailed}>重试</button> : null}
        </div>
      ) : null}

      {room ? (
        <section className="chat-room-session" aria-label={`会话 ${room.name}`}>
          <h4>
            {room.name}
            <span className="chat-room-status">状态：{STATUS_LABEL[room.status]} · 已完成 {room.step_index} 步</span>
          </h4>
          {sessionLoading ? <p className="plot-hint" role="status">正在读取会话…</p> : null}
          <ol className="chat-room-messages" aria-label="消息流">
            {room.history.map((step) => (
              <li key={step.step_no} className="chat-room-message">
                <p className="chat-room-message-meta">
                  第 {step.step_no} 步{step.speaker ? ` · ${step.speaker}` : ''}
                </p>
                {step.prompt ? <p className="chat-room-message-prompt">推衍要求：{step.prompt}</p> : null}
                <p className="chat-room-message-content">{step.content}</p>
              </li>
            ))}
            {generating ? (
              <li className="chat-room-message is-pending" role="status">
                第 {room.step_index + 1} 步生成中…
              </li>
            ) : null}
          </ol>
          {room.history.length === 0 && !generating ? (
            <p className="plot-hint">还没有推衍消息；填写推衍要求后开始第 1 步。</p>
          ) : null}

          <form
            className="plot-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (!canAdvance || generating) return;
              void advance(room.id, room.status === 'paused' ? 'continue' : 'step');
            }}
          >
            <label>
              推衍要求
              <textarea
                aria-label="推衍要求"
                value={prompt}
                rows={3}
                maxLength={2000}
                disabled={!canAdvance || generating}
                placeholder="可选：本步希望推进的方向、需要带入的剧情节点"
                onChange={(event) => setPrompt(event.target.value)}
              />
            </label>
            <div className="plot-form-actions">
              <button type="submit" disabled={!canAdvance || generating}>
                {generating ? '生成中…' : advanceLabel}
              </button>
            </div>
            {advancedHint ? <p className="plot-hint">{advancedHint}</p> : null}
          </form>

          {advanceError ? (
            <div className="plot-error" role="alert">
              <span>{advanceError}</span>
              {retry?.kind === 'advance' ? <button type="button" onClick={retryFailed}>重试</button> : null}
            </div>
          ) : null}
          {notice ? <p className="plot-notice" role="status">{notice}</p> : null}
        </section>
      ) : (
        !sessionLoading && !sessionError ? <p className="plot-hint">选择或新建会话后开始推衍。</p> : null
      )}
    </section>
  );
}
