import { useSyncExternalStore } from 'react';
import type {
  AgentTaskCandidate,
  AgentTaskChannel,
  AgentTaskChannelSource,
  AgentTaskEntry,
  AgentTaskMessage,
  AgentTaskScope
} from '@storyforge/contracts';

/** 窗口预填信息：既用于新任务草稿，也用于从任务记录恢复既有会话（P3-5） */

// 浮窗窗口状态（P3-2）：模块级 store，组件外也可直接 openAgentTaskWindow 打开窗口
// （应用壳层只挂一次 <AgentTaskWindowHost />）。不持久化 prompt 正文与凭据。

export interface AgentTaskAgentOption {
  id: string;
  name: string;
}

/** 入口打开浮窗时传入的任务预填信息（未发送前只是草稿，不写库） */
export interface OpenAgentTaskWindowInput {
  scope: AgentTaskScope;
  entry: AgentTaskEntry;
  title: string;
  workId?: string | null;
  chapterId?: string | null;
  agentId: string;
  agentName: string;
  availableAgents?: AgentTaskAgentOption[];
  context?: Record<string, unknown>;
  prefillMessage?: string;
  channel?: AgentTaskChannel;
  /** 恢复已有会话时传入；缺省为未发送的新任务草稿 */
  sessionId?: string | null;
  agentLocked?: boolean;
  channelSource?: AgentTaskChannelSource;
  messages?: AgentTaskMessage[];
  candidates?: AgentTaskCandidate[];
}

export interface AgentTaskWindowState {
  id: string;
  /** null 表示首次发送前的预填草稿；创建会话后写入会话 ID */
  sessionId: string | null;
  scope: AgentTaskScope;
  entry: AgentTaskEntry;
  title: string;
  workId: string | null;
  chapterId: string | null;
  agentId: string;
  agentName: string;
  availableAgents: AgentTaskAgentOption[];
  /** 首次发送成功后锁定，后续不可更换 Agent */
  agentLocked: boolean;
  channel: AgentTaskChannel;
  channelSource: AgentTaskChannelSource;
  context: Record<string, unknown>;
  contextEditing: boolean;
  contextDraft: string;
  draftMessage: string;
  messages: AgentTaskMessage[];
  candidates: AgentTaskCandidate[];
  busy: boolean;
  error: string;
  minimized: boolean;
}

let sequence = 0;
let windows: AgentTaskWindowState[] = [];
let snapshot: AgentTaskWindowState[] = windows;
const listeners = new Set<() => void>();

function emit(): void {
  snapshot = windows;
  for (const listener of listeners) listener();
}

export function subscribeAgentTaskWindows(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getAgentTaskWindowsSnapshot(): AgentTaskWindowState[] {
  return snapshot;
}

/** 壳层渲染用：订阅全部浮窗窗口 */
export function useAgentTaskWindows(): AgentTaskWindowState[] {
  return useSyncExternalStore(subscribeAgentTaskWindows, getAgentTaskWindowsSnapshot, getAgentTaskWindowsSnapshot);
}

export function openAgentTaskWindow(input: OpenAgentTaskWindowInput): string {
  sequence += 1;
  const id = `agent-task-window-${sequence}`;
  const channel = input.channel ?? 'platform';
  const next: AgentTaskWindowState = {
    id,
    sessionId: input.sessionId ?? null,
    scope: input.scope,
    entry: input.entry,
    title: input.title,
    workId: input.workId ?? null,
    chapterId: input.chapterId ?? null,
    agentId: input.agentId,
    agentName: input.agentName,
    availableAgents: input.availableAgents ?? [],
    agentLocked: input.agentLocked ?? false,
    channel,
    channelSource: input.channelSource ?? (channel === 'model' ? 'manual_model' : 'default_platform'),
    context: input.context ?? {},
    contextEditing: false,
    contextDraft: JSON.stringify(input.context ?? {}, null, 2),
    draftMessage: input.prefillMessage ?? '',
    messages: input.messages ?? [],
    candidates: input.candidates ?? [],
    busy: false,
    error: '',
    minimized: false
  };
  windows = [...windows, next];
  emit();
  return id;
}

export function updateAgentTaskWindow(
  windowId: string,
  updater: (current: AgentTaskWindowState) => AgentTaskWindowState
): void {
  const index = windows.findIndex((item) => item.id === windowId);
  if (index < 0) return;
  const current = windows[index]!;
  windows = windows.map((item, itemIndex) => (itemIndex === index ? updater(current) : item));
  emit();
}

export function minimizeAgentTaskWindow(windowId: string): void {
  updateAgentTaskWindow(windowId, (current) => ({ ...current, minimized: true }));
}

export function restoreAgentTaskWindow(windowId: string): void {
  updateAgentTaskWindow(windowId, (current) => ({ ...current, minimized: false }));
}

export function closeAgentTaskWindow(windowId: string): void {
  windows = windows.filter((item) => item.id !== windowId);
  emit();
}

/** 仅测试用：清空全部浮窗状态 */
export function resetAgentTaskWindows(): void {
  windows = [];
  emit();
}
