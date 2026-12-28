import type { AgentTaskChannel, AgentTaskEntry, AgentTaskScope } from '@storyforge/contracts';
import { readFeatureFlag } from '../editor/feature-flags';
import { listAgents } from '../agent/agent-client';
import { openAgentTaskWindow, type AgentTaskAgentOption } from './agent-task-window-store';

// ───────────────────────────── 入口适配器（P3-4） ─────────────────────────────
// 各入口只调用本模块做「开关二选一」：
// - 关闭（默认）：返回 { opened: false, reason: 'disabled' }，入口保持既有旧 AI 任务面板/调用；
// - 开启：解析可用 Agent，打开浮窗并预填指令与上下文，不发起任何旧接口请求（同一触发不双请求）。
// 浮窗只预填草稿，等待作者点击发送才创建会话（不自动调用平台/模型）。

/** 读取运行态开关：agent.taskWindow 与后端 AGENT_TASK_WINDOW dual 绑定，默认关 */
export function isAgentTaskWindowEnabled(): boolean {
  return readFeatureFlag('agent.taskWindow');
}

export interface AgentTaskEntryLaunchInput {
  scope: AgentTaskScope;
  entry: AgentTaskEntry;
  title: string;
  workId?: string | null;
  chapterId?: string | null;
  context?: Record<string, unknown>;
  prefillMessage?: string;
  channel?: AgentTaskChannel;
}

export interface AgentTaskEntryLaunchDeps {
  listAgents?: typeof listAgents;
}

export type AgentTaskEntryLaunchResult =
  | { opened: true; windowId: string }
  | { opened: false; reason: 'disabled' | 'no_agent' | 'failed'; message?: string };

/** 优先默认 Agent，其次第一个启用中的 Agent；全部停用/归档时视为不可用（不静默改走旧接口） */
export function pickEntryAgent(
  agents: ReadonlyArray<{ id: string; name: string; status?: string; is_default?: boolean }>
): AgentTaskAgentOption | null {
  const active = agents.filter((agent) => agent.status === 'active' || agent.status === undefined);
  if (active.length === 0) return null;
  const preferred = active.find((agent) => agent.is_default === true) ?? active[0]!;
  return { id: preferred.id, name: preferred.name };
}

/**
 * 入口触发：开关开启时打开浮窗（预填但不发送）。
 * 返回 opened=false 时由调用方按原因提示，不得再回退调用旧接口，避免同一触发产生两套请求。
 */
export async function launchAgentTaskEntry(
  input: AgentTaskEntryLaunchInput,
  deps: AgentTaskEntryLaunchDeps = {}
): Promise<AgentTaskEntryLaunchResult> {
  if (!isAgentTaskWindowEnabled()) return { opened: false, reason: 'disabled' };
  try {
    const { agents } = await (deps.listAgents ?? listAgents)();
    const picked = pickEntryAgent(agents);
    const availableAgents: AgentTaskAgentOption[] = agents
      .filter((agent) => agent.status === 'active' || agent.status === undefined)
      .map((agent) => ({ id: agent.id, name: agent.name }));
    if (!picked) {
      return { opened: false, reason: 'no_agent', message: '请先在智能体管理中启用一个 Agent 再发起任务' };
    }
    const windowId = openAgentTaskWindow({
      scope: input.scope,
      entry: input.entry,
      title: input.title,
      workId: input.workId ?? null,
      chapterId: input.chapterId ?? null,
      agentId: picked.id,
      agentName: picked.name,
      availableAgents,
      context: input.context ?? {},
      ...(input.prefillMessage !== undefined ? { prefillMessage: input.prefillMessage } : {}),
      ...(input.channel !== undefined ? { channel: input.channel } : {})
    });
    return { opened: true, windowId };
  } catch (cause) {
    return {
      opened: false,
      reason: 'failed',
      message: cause instanceof Error ? cause.message : '打开 Agent 任务浮窗失败'
    };
  }
}

/** 入口失败提示文案（无 Agent / 拉取失败） */
export function describeEntryLaunchFailure(result: AgentTaskEntryLaunchResult): string {
  if (result.opened || result.reason === 'disabled') return '';
  return result.message ?? '打开 Agent 任务浮窗失败';
}
