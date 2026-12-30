import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConflictException, NotFoundException } from '@nestjs/common';
import type { CreateAgentTaskSessionRequest } from '@storyforge/contracts';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { AgentEntity } from '../database/agent.entity';
import { AgentTaskSessionEntity } from '../database/agent-task-session.entity';
import { AgentTaskCandidateEntity } from '../database/agent-task-candidate.entity';
import { AgentTaskEventService } from './agent-task-event.service';
import { AgentTaskSessionService } from './agent-task-session.service';

// 数据库级用例：依赖 PostgreSQL（交 CI 覆盖；本地无数据库时不跑本文件）
let fixture: WritingFixture;
let eventService: AgentTaskEventService;
let service: AgentTaskSessionService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  eventService = new AgentTaskEventService(fixture.dataSource);
  service = new AgentTaskSessionService(fixture.dataSource, eventService);
});

afterEach(async () => {
  await destroyWritingFixture(fixture);
});

async function createAgent(authorId: string, name = '浮窗 Agent'): Promise<string> {
  const repo = fixture.dataSource.getRepository(AgentEntity);
  // ai_agents.id 无数据库默认值（迁移 1760200000000），与全仓口径一致显式生成
  const saved = await repo.save(repo.create({ id: randomUUID(), author_id: authorId, name, platform: 'mock', model_id: 'mock-model' }));
  return saved.id;
}

function createInput(
  agentId: string,
  overrides: Partial<CreateAgentTaskSessionRequest> = {}
): CreateAgentTaskSessionRequest {
  return {
    scope: 'chapter',
    entry: 'workbench',
    work_id: fixture.workId,
    chapter_id: fixture.chapterId,
    agent_id: agentId,
    context: { chapter_title: '第一章' },
    channel: 'platform',
    message: '请续写下一段',
    ...overrides
  };
}

describe('AgentTaskSessionService', () => {
  describe('createSession', () => {
    it('首次发送创建会话、锁定 Agent、写入首轮两条消息与状态事件', async () => {
      const agentId = await createAgent(fixture.authorId);
      const result = await service.createSession(fixture.authorId, createInput(agentId));

      expect(result.session.status).toBe('running');
      expect(result.session.agent_locked_at).not.toBeNull();
      expect(result.session.channel).toBe('platform');
      expect(result.session.channel_source).toBe('default_platform');
      expect(result.session.last_turn_no).toBe(1);
      expect(result.session.context).toEqual({ chapter_title: '第一章' });
      expect(result.session.work_id).toBe(fixture.workId);
      expect(result.session.chapter_id).toBe(fixture.chapterId);

      expect(result.messages).toHaveLength(2);
      const [userMessage, assistantMessage] = result.messages;
      expect(userMessage!.role).toBe('user');
      expect(userMessage!.content).toBe('请续写下一段');
      expect(userMessage!.status).toBe('succeeded');
      expect(userMessage!.channel).toBeNull();
      expect(assistantMessage!.role).toBe('assistant');
      expect(assistantMessage!.status).toBe('queued');
      expect(assistantMessage!.channel).toBe('platform');
      expect(assistantMessage!.agent_id).toBe(agentId);

      const events = await eventService.listEvents(fixture.authorId, result.session.id, 0);
      expect(events).toHaveLength(1);
      expect(events[0]!.seq).toBe(1);
      expect(events[0]!.type).toBe('session_status');
      expect(events[0]!.payload).toMatchObject({ status: 'running', turn_no: 1 });
    });

    it('首次发送即选模型通道时来源记为 manual_model', async () => {
      const agentId = await createAgent(fixture.authorId);
      const result = await service.createSession(fixture.authorId, createInput(agentId, { channel: 'model' }));
      expect(result.session.channel).toBe('model');
      expect(result.session.channel_source).toBe('manual_model');
      expect(result.messages[1]!.channel).toBe('model');
    });

    it('拒绝他人 Agent、他人作品与他人章节（统一 404）', async () => {
      const ownAgent = await createAgent(fixture.authorId);
      const otherAgent = await createAgent(fixture.otherAuthorId, '他人 Agent');

      await expect(service.createSession(fixture.authorId, createInput(otherAgent))).rejects.toMatchObject({
        response: { code: 'AGENT_NOT_FOUND' }
      });

      const { WorkService } = await import('../writing/work.service');
      const otherWork = await new WorkService(fixture.dataSource).create(fixture.otherAuthorId, {
        title: '他人作品',
        description: ''
      });
      await expect(
        service.createSession(fixture.authorId, createInput(ownAgent, { work_id: otherWork.work.id, chapter_id: null }))
      ).rejects.toMatchObject({ response: { code: 'WORK_NOT_FOUND' } });

      const otherChapterId = otherWork.first_chapter_id;
      await expect(
        service.createSession(fixture.authorId, createInput(ownAgent, { work_id: null, chapter_id: otherChapterId }))
      ).rejects.toMatchObject({ response: { code: 'CHAPTER_NOT_FOUND' } });

      // 章节存在但不属于传入的作品
      await expect(
        service.createSession(fixture.authorId, createInput(ownAgent, { chapter_id: otherChapterId }))
      ).rejects.toMatchObject({ response: { code: 'CHAPTER_NOT_FOUND' } });
    });
  });

  describe('appendMessage', () => {
    it('递增轮次并沿用会话当前 Agent 与通道', async () => {
      const agentId = await createAgent(fixture.authorId);
      const created = await service.createSession(fixture.authorId, createInput(agentId));
      const sessionId = created.session.id;

      // 通道切换到模型：本轮（第 2 轮）起生效
      await service.switchChannel(fixture.authorId, sessionId, { channel: 'model' });
      const appended = await service.appendMessage(fixture.authorId, sessionId, { content: '再多一些细节' });

      expect(appended.messages).toHaveLength(2);
      expect(appended.messages[0]!.turn_no).toBe(2);
      expect(appended.messages[0]!.content).toBe('再多一些细节');
      expect(appended.messages[1]!.status).toBe('queued');
      expect(appended.messages[1]!.channel).toBe('model');
      expect(appended.messages[1]!.agent_id).toBe(agentId);

      const detail = await service.getSession(fixture.authorId, sessionId);
      expect(detail.session.last_turn_no).toBe(2);
      expect(detail.session.status).toBe('running');
      expect(detail.messages).toHaveLength(4);
      // 同轮次 user 排在 assistant 之前
      expect(detail.messages.map((message) => `${message.turn_no}:${message.role}`)).toEqual([
        '1:user',
        '1:assistant',
        '2:user',
        '2:assistant'
      ]);
    });

    it('会话已取消时拒绝追加（409 AGENT_SESSION_CANCELLED）', async () => {
      const agentId = await createAgent(fixture.authorId);
      const created = await service.createSession(fixture.authorId, createInput(agentId));
      await fixture.dataSource
        .getRepository(AgentTaskSessionEntity)
        .update({ id: created.session.id }, { status: 'cancelled' });

      await expect(service.appendMessage(fixture.authorId, created.session.id, { content: '继续' }))
        .rejects.toBeInstanceOf(ConflictException);
      await expect(service.appendMessage(fixture.authorId, created.session.id, { content: '继续' }))
        .rejects.toMatchObject({ response: { code: 'AGENT_SESSION_CANCELLED' } });
    });

    it('他人会话返回 404', async () => {
      const agentId = await createAgent(fixture.authorId);
      const created = await service.createSession(fixture.authorId, createInput(agentId));
      await expect(service.appendMessage(fixture.otherAuthorId, created.session.id, { content: '越权' }))
        .rejects.toMatchObject({ response: { code: 'AGENT_SESSION_NOT_FOUND' } });
    });
  });

  describe('switchChannel', () => {
    it('手动切模型与切回平台记录来源、事件并仅影响后续轮次', async () => {
      const agentId = await createAgent(fixture.authorId);
      const created = await service.createSession(fixture.authorId, createInput(agentId));
      const sessionId = created.session.id;

      const toModel = await service.switchChannel(fixture.authorId, sessionId, { channel: 'model' });
      expect(toModel.session.channel).toBe('model');
      expect(toModel.session.channel_source).toBe('manual_model');

      const toPlatform = await service.switchChannel(fixture.authorId, sessionId, { channel: 'platform' });
      expect(toPlatform.session.channel).toBe('platform');
      expect(toPlatform.session.channel_source).toBe('manual_platform');

      const events = await eventService.listEvents(fixture.authorId, sessionId, 1);
      expect(events.map((event) => event.type)).toEqual(['channel_switched', 'channel_switched']);
      expect(events[0]!.payload).toMatchObject({ channel: 'model', channel_source: 'manual_model', effective: 'next_turn' });
      expect(events[1]!.payload).toMatchObject({ channel: 'platform', channel_source: 'manual_platform' });
      // 序号严格递增
      expect(events[0]!.seq).toBeLessThan(events[1]!.seq);
    });

    it('取消的会话切换通道报 409 AGENT_CHANNEL_SWITCH_INVALID', async () => {
      const agentId = await createAgent(fixture.authorId);
      const created = await service.createSession(fixture.authorId, createInput(agentId));
      await fixture.dataSource
        .getRepository(AgentTaskSessionEntity)
        .update({ id: created.session.id }, { status: 'cancelled' });

      await expect(service.switchChannel(fixture.authorId, created.session.id, { channel: 'model' }))
        .rejects.toMatchObject({ response: { code: 'AGENT_CHANNEL_SWITCH_INVALID' } });
    });
  });

  describe('updateContext', () => {
    it('更新可见上下文快照并随会话保存', async () => {
      const agentId = await createAgent(fixture.authorId);
      const created = await service.createSession(fixture.authorId, createInput(agentId));
      const updated = await service.updateContext(fixture.authorId, created.session.id, {
        context: { chapter_title: '第二章', selection: '雨夜' }
      });
      expect(updated.session.context).toEqual({ chapter_title: '第二章', selection: '雨夜' });

      const detail = await service.getSession(fixture.authorId, created.session.id);
      expect(detail.session.context).toEqual({ chapter_title: '第二章', selection: '雨夜' });
    });
  });

  describe('listSessions 与 getSession', () => {
    it('按作者隔离并支持作品 / scope / entry / 状态筛选与分页', async () => {
      const ownAgent = await createAgent(fixture.authorId);
      const otherAgent = await createAgent(fixture.otherAuthorId, '他人 Agent');

      const chapterSession = await service.createSession(fixture.authorId, createInput(ownAgent));
      await service.createSession(
        fixture.authorId,
        createInput(ownAgent, { scope: 'plot', entry: 'plot', chapter_id: null })
      );
      await service.createSession(
        fixture.otherAuthorId,
        createInput(otherAgent, { work_id: null, chapter_id: null, entry: 'knowledge', scope: 'knowledge_job' })
      );

      const all = await service.listSessions(fixture.authorId, {});
      expect(all.total).toBe(2);
      expect(all.sessions).toHaveLength(2);
      expect(all.page).toBe(1);
      expect(all.page_size).toBe(20);

      const onlyPlot = await service.listSessions(fixture.authorId, { entry: 'plot', scope: 'plot' });
      expect(onlyPlot.total).toBe(1);
      expect(onlyPlot.sessions[0]!.entry).toBe('plot');

      const byWork = await service.listSessions(fixture.authorId, { work_id: fixture.workId });
      expect(byWork.total).toBe(2);
      expect(byWork.sessions.map((session) => session.id)).toContain(chapterSession.session.id);

      const otherList = await service.listSessions(fixture.otherAuthorId, {});
      expect(otherList.total).toBe(1);
      expect(otherList.sessions[0]!.scope).toBe('knowledge_job');

      const page2 = await service.listSessions(fixture.authorId, { page: 2, page_size: 1 });
      expect(page2.sessions).toHaveLength(1);
      expect(page2.total).toBe(2);
    });

    it('会话详情返回消息与候选，跨作者访问 404', async () => {
      const agentId = await createAgent(fixture.authorId);
      const created = await service.createSession(fixture.authorId, createInput(agentId));
      const assistant = created.messages[1]!;

      const candidateRepo = fixture.dataSource.getRepository(AgentTaskCandidateEntity);
      await candidateRepo.save(
        candidateRepo.create({
          session_id: created.session.id,
          source_message_id: assistant.id,
          mode: 'convert',
          kind: 'generation',
          scope: 'chapter',
          payload: { content: '候选正文' },
          status: 'pending'
        })
      );

      const detail = await service.getSession(fixture.authorId, created.session.id);
      expect(detail.candidates).toHaveLength(1);
      expect(detail.candidates[0]!.source_message_id).toBe(assistant.id);
      expect(detail.messages).toHaveLength(2);

      await expect(service.getSession(fixture.otherAuthorId, created.session.id)).rejects.toBeInstanceOf(
        NotFoundException
      );
      await expect(service.getSession(fixture.otherAuthorId, created.session.id)).rejects.toMatchObject({
        response: { code: 'AGENT_SESSION_NOT_FOUND' }
      });
    });
  });
});

describe('AgentTaskEventService', () => {
  it('同一会话事件 seq 单调递增，after 游标补取与跨作者 404', async () => {
    const agentId = await createAgent(fixture.authorId);
    const created = await service.createSession(fixture.authorId, createInput(agentId));
    const sessionId = created.session.id;

    await eventService.append(sessionId, 'message_completed', { turn_no: 1 });
    await eventService.append(sessionId, 'candidate_created', { candidate_id: 'c-1' });

    const all = await eventService.listEvents(fixture.authorId, sessionId, 0);
    expect(all.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(all.map((event) => event.type)).toEqual(['session_status', 'message_completed', 'candidate_created']);

    const afterOne = await eventService.listEvents(fixture.authorId, sessionId, 1);
    expect(afterOne.map((event) => event.seq)).toEqual([2, 3]);

    await expect(eventService.listEvents(fixture.otherAuthorId, sessionId, 0)).rejects.toMatchObject({
      response: { code: 'AGENT_SESSION_NOT_FOUND' }
    });
    await expect(
      eventService.append('00000000-0000-4000-8000-0000000000ff', 'session_status', {})
    ).rejects.toMatchObject({ response: { code: 'AGENT_SESSION_NOT_FOUND' } });
  });
});
