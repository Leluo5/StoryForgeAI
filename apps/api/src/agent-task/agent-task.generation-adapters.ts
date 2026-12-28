import { Injectable } from '@nestjs/common';
import type { AgentTaskScope } from '@storyforge/contracts';
import { AGENT_TASK_PROMPT_TEMPLATES } from './agent-task.prompt';
import {
  AgentTaskCandidateInvalidError,
  type GenerationConvertInput,
  type GenerationTaskAdapter
} from './agent-task-candidate.types';
import type { AgentTaskSessionEntity } from '../database/agent-task-session.entity';

/** 从会话上下文中读取合法的选区信息（editor scope 候选转换使用） */
function readEditorSelection(context: Record<string, unknown>):
  | { from: number; to: number; kind: 'insert' | 'replace' }
  | null {
  const from = context.from;
  const to = context.to;
  if (
    typeof from !== 'number' ||
    typeof to !== 'number' ||
    !Number.isInteger(from) ||
    !Number.isInteger(to) ||
    from < 0 ||
    to < from
  ) {
    return null;
  }
  const rawKind = context.kind ?? context.selection_kind ?? 'replace';
  if (rawKind !== 'insert' && rawKind !== 'replace') return null;
  return { from, to, kind: rawKind };
}

function emptyMessage(content: string): string {
  return content.trim();
}

function basePayload(input: GenerationConvertInput): Record<string, unknown> {
  const content = emptyMessage(input.content);
  if (!content) {
    throw new AgentTaskCandidateInvalidError('来源消息内容为空，无法生成候选');
  }
  if (input.sourceMessage.status !== 'succeeded') {
    throw new AgentTaskCandidateInvalidError('来源消息尚未完成，无法生成候选');
  }
  return {
    scope: input.session.scope,
    content,
    channel_at_generation: input.channel,
    source_message_id: input.sourceMessage.id,
    source_turn_no: input.sourceMessage.turn_no
  };
}

function buildInitialContext(
  scope: AgentTaskScope,
  session: Pick<AgentTaskSessionEntity, 'work_id' | 'chapter_id' | 'context'>
): Record<string, unknown> {
  const context = { ...(session.context ?? {}) };
  const result: Record<string, unknown> = {
    ...context,
    scope,
    work_id: session.work_id,
    chapter_id: session.chapter_id
  };
  if (scope === 'editor') {
    const selection = readEditorSelection(context);
    if (selection) result.selection = selection;
  }
  return result;
}

function makeAdapter(scope: AgentTaskScope): GenerationTaskAdapter {
  return {
    scope,
    template: AGENT_TASK_PROMPT_TEMPLATES[scope],
    initialContext: (session) => buildInitialContext(scope, session),
    convert: (input) => {
      const payload = basePayload(input);
      if (scope === 'editor') {
        const selection = readEditorSelection(input.session.context ?? {});
        if (!selection) {
          throw new AgentTaskCandidateInvalidError(
            '选区任务缺少合法的 from/to/kind 上下文，无法转换候选'
          );
        }
        payload.editor_selection = selection;
      }
      return payload;
    }
  };
}

/**
 * 生成任务适配器注册表（P2-1）。
 * - 四类生成任务均提供模板、初始上下文与转换规则；
 * - 转换只读来源助手消息，不调用模型；
 * - 不修改原作品数据，非法输出统一抛 AgentTaskCandidateInvalidError。
 */
@Injectable()
export class AgentTaskGenerationAdapters {
  private readonly adapters = new Map<AgentTaskScope, GenerationTaskAdapter>([
    ['chapter', makeAdapter('chapter')],
    ['editor', makeAdapter('editor')],
    ['plot', makeAdapter('plot')],
    ['character', makeAdapter('character')]
  ]);

  get(scope: AgentTaskScope): GenerationTaskAdapter | null {
    return this.adapters.get(scope) ?? null;
  }

  has(scope: AgentTaskScope): boolean {
    return this.adapters.has(scope);
  }

  scopes(): AgentTaskScope[] {
    return [...this.adapters.keys()];
  }
}
