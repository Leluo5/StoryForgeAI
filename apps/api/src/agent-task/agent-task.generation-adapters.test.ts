import { describe, expect, it } from 'vitest';
import type { AgentTaskScope } from '@storyforge/contracts';
import type { AgentTaskSessionEntity } from '../database/agent-task-session.entity';
import type { AgentTaskMessageEntity } from '../database/agent-task-message.entity';
import { AgentTaskGenerationAdapters } from './agent-task.generation-adapters';
import { AgentTaskCandidateInvalidError } from './agent-task-candidate.types';

const NOW = new Date('2026-12-28T08:00:00.000Z');

function makeSession(scope: AgentTaskScope, context: Record<string, unknown> = {}): AgentTaskSessionEntity {
  return {
    id: 'session-1',
    author_id: 'author-1',
    work_id: 'work-1',
    chapter_id: scope === 'editor' || scope === 'chapter' ? 'chapter-1' : null,
    scope,
    entry: 'workbench',
    agent_id: 'agent-1',
    agent_locked_at: NOW,
    channel: 'platform',
    channel_source: 'default_platform',
    platform_session_ref: {},
    context,
    status: 'idle',
    last_turn_no: 1,
    created_at: NOW,
    updated_at: NOW
  } as AgentTaskSessionEntity;
}

function makeAssistant(content: string, status = 'succeeded'): AgentTaskMessageEntity {
  return {
    id: 'message-1',
    session_id: 'session-1',
    turn_no: 1,
    role: 'assistant',
    content,
    status,
    channel: 'platform',
    agent_id: 'agent-1',
    model_catalog_id: null,
    error: null,
    metadata: {},
    created_at: NOW,
    updated_at: NOW
  } as AgentTaskMessageEntity;
}

describe('AgentTaskGenerationAdapters（P2-1）', () => {
  const adapters = new AgentTaskGenerationAdapters();

  it('四类生成任务均有适配器与模板', () => {
    for (const scope of ['chapter', 'editor', 'plot', 'character'] as const) {
      const adapter = adapters.get(scope);
      expect(adapter).not.toBeNull();
      expect(adapter!.template.length).toBeGreaterThan(0);
    }
    expect(adapters.scopes().sort()).toEqual(['chapter', 'character', 'editor', 'plot']);
  });

  it('初始上下文继承可见上下文并附加 scope/work/chapter，不修改原对象', () => {
    const session = makeSession('chapter', { chapter_title: '第一章', custom: 1 });
    const context = adapters.get('chapter')!.initialContext(session);
    expect(context).toMatchObject({
      scope: 'chapter',
      work_id: 'work-1',
      chapter_id: 'chapter-1',
      chapter_title: '第一章',
      custom: 1
    });
    expect(session.context).toEqual({ chapter_title: '第一章', custom: 1 });
  });

  it('chapter 转换生成候选载荷：携带来源消息与通道，不调用模型', () => {
    const session = makeSession('chapter');
    const payload = adapters.get('chapter')!.convert({
      session,
      sourceMessage: makeAssistant('  一段正文  '),
      content: '  一段正文  ',
      mode: 'convert',
      channel: 'platform'
    });
    expect(payload).toEqual({
      scope: 'chapter',
      content: '一段正文',
      channel_at_generation: 'platform',
      source_message_id: 'message-1',
      source_turn_no: 1
    });
  });

  it('plot / character 转换同样生成最小载荷', () => {
    for (const scope of ['plot', 'character'] as const) {
      const payload = adapters.get(scope)!.convert({
        session: makeSession(scope),
        sourceMessage: makeAssistant('创作方案'),
        content: '创作方案',
        mode: 'convert',
        channel: 'model'
      });
      expect(payload.scope).toBe(scope);
      expect(payload.channel_at_generation).toBe('model');
      expect(payload.content).toBe('创作方案');
    }
  });

  it('执行器任务：从上下文读取 from/to/kind 写入 editor_selection', () => {
    const session = makeSession('editor', { from: 2, to: 8, kind: 'replace' });
    expect(adapters.get('editor')!.initialContext(session).selection).toEqual({
      from: 2,
      to: 8,
      kind: 'replace'
    });
    const payload = adapters.get('editor')!.convert({
      session,
      sourceMessage: makeAssistant('润色后的正文'),
      content: '润色后的正文',
      mode: 'convert',
      channel: 'platform'
    });
    expect(payload.editor_selection).toEqual({ from: 2, to: 8, kind: 'replace' });
  });

  it('editor 缺少合法选区上下文时拒绝转换', () => {
    const session = makeSession('editor', { from: 5, to: 2 });
    expect(() =>
      adapters.get('editor')!.convert({
        session,
        sourceMessage: makeAssistant('正文'),
        content: '正文',
        mode: 'convert',
        channel: 'platform'
      })
    ).toThrow(AgentTaskCandidateInvalidError);
  });

  it('来源消息为空或未完成时抛出候选非法错误', () => {
    const session = makeSession('chapter');
    expect(() =>
      adapters.get('chapter')!.convert({
        session,
        sourceMessage: makeAssistant(''),
        content: '   ',
        mode: 'convert',
        channel: 'platform'
      })
    ).toThrow(AgentTaskCandidateInvalidError);
    expect(() =>
      adapters.get('chapter')!.convert({
        session,
        sourceMessage: makeAssistant('正文', 'failed'),
        content: '正文',
        mode: 'convert',
        channel: 'platform'
      })
    ).toThrow(AgentTaskCandidateInvalidError);
  });
});
