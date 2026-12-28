import { Inject, Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { markdownToDocument } from '@storyforge/editor-schema';
import { ChapterEntity } from '../database/chapter.entity';
import { RevisionSetEntity } from '../database/revision-set.entity';
import { AiTaskEntity } from '../database/ai-task.entity';
import { WorkEntity } from '../database/work.entity';
import { AuditService } from '../revision/audit.service';
import { toRevisionOperations } from '../ai/ai-result.mapper';
import {
  AgentTaskCandidateInvalidError,
  type AgentTaskGenerationCarrierPort,
  type GenerationCarrierWriteInput,
  type GenerationCarrierWriteResult
} from './agent-task-candidate.types';

function readSelection(
  payload: Record<string, unknown>,
  context: Record<string, unknown>
): { from: number; to: number; kind: 'insert' | 'replace' } | null {
  const source =
    payload.editor_selection && typeof payload.editor_selection === 'object'
      ? (payload.editor_selection as Record<string, unknown>)
      : context;
  const from = source.from;
  const to = source.to;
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
  const rawKind = source.kind ?? 'replace';
  if (rawKind !== 'insert' && rawKind !== 'replace') return null;
  return { from, to, kind: rawKind };
}

/**
 * 生成任务候选确认后的既有载体写入（P2-1 / P2-4）。
 * - chapter：助手输出按 Markdown 解析为 ProseMirror 文档，与当前章节计算整文档替换操作，
 *   写入既有 AI 修订集（actor_type='ai', ai_set=true），后续沿用既有修订确认流程；
 * - editor：按会话上下文选区生成 replace 步骤，写入既有 AI 修订集；
 * - plot / character：写入既有 AI 任务记录（input_summary 携带候选输出与来源消息），
 *   保留「AI 任务」载体与可追溯性，等待既有流程消费；
 * - 全部写入不修改正文，确认消费仍由既有修订/任务流程完成。
 */
@Injectable()
export class AgentTaskGenerationCarrier implements AgentTaskGenerationCarrierPort {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Optional() @Inject(AuditService) private readonly auditService?: AuditService
  ) {}

  async write(input: GenerationCarrierWriteInput): Promise<GenerationCarrierWriteResult> {
    const { authorId, session, candidate, payload } = input;
    const content = typeof payload.content === 'string' ? payload.content.trim() : '';
    if (!content) throw new AgentTaskCandidateInvalidError('候选正文为空');

    if (session.scope === 'chapter' || session.scope === 'editor') {
      return this.writeRevisionCarrier(authorId, session, candidate.id, payload, content);
    }
    if (session.scope === 'plot' || session.scope === 'character') {
      return this.writeAiTaskCarrier(authorId, session, candidate.id, content, payload);
    }
    throw new AgentTaskCandidateInvalidError(`不支持的生成任务类型：${session.scope}`);
  }

  private async writeRevisionCarrier(
    authorId: string,
    session: GenerationCarrierWriteInput['session'],
    candidateId: string,
    payload: Record<string, unknown>,
    content: string
  ): Promise<GenerationCarrierWriteResult> {
    const workId = session.work_id;
    const chapterId = session.chapter_id;
    if (!workId || !chapterId) {
      throw new AgentTaskCandidateInvalidError('章节类候选缺少作品或章节归属');
    }

    const result = await this.dataSource.transaction(async (manager) => {
      const chapter = await manager.getRepository(ChapterEntity).findOneBy({
        id: chapterId,
        work_id: workId
      });
      if (!chapter) throw new AgentTaskCandidateInvalidError('章节不存在或不属于当前作品');

      let operations: Array<Record<string, unknown>>;
      if (session.scope === 'chapter') {
        let candidateDocument;
        try {
          candidateDocument = markdownToDocument(content);
        } catch {
          throw new AgentTaskCandidateInvalidError('候选正文 Markdown 解析失败');
        }
        operations = toRevisionOperations(chapter.document, candidateDocument);
        if (operations.length === 0) {
          throw new AgentTaskCandidateInvalidError('候选与当前正文无差异');
        }
      } else {
        const selection = readSelection(payload, session.context ?? {});
        if (!selection) {
          throw new AgentTaskCandidateInvalidError('选区候选缺少合法的 from/to/kind');
        }
        const { from, to, kind } = selection;
        const step =
          kind === 'insert'
            ? { stepType: 'replace', from, to: from, slice: { content: [{ type: 'text', text: content }] } }
            : { stepType: 'replace', from, to, slice: { content: [{ type: 'text', text: content }] } };
        operations = [step];
      }

      const entity = manager.getRepository(RevisionSetEntity).create();
      entity.id = randomUUID();
      entity.chapter_id = chapter.id;
      entity.base_version = chapter.version;
      entity.actor_type = 'ai';
      entity.actor_id = null;
      entity.operations = operations.map((step, index) => ({ index, step, status: 'pending' }));
      entity.status = 'pending';
      entity.ai_set = true;
      await manager.save(entity);

      await this.auditService?.record(
        authorId,
        'revision_create',
        'revision_set',
        entity.id,
        {
          chapter_id: chapter.id,
          actor_type: 'ai',
          base_version: chapter.version,
          operation_count: operations.length,
          ai_set: true,
          agent_task_candidate_id: candidateId
        },
        workId
      );
      return { revision_set_id: entity.id };
    });
    return result;
  }

  private async writeAiTaskCarrier(
    authorId: string,
    session: GenerationCarrierWriteInput['session'],
    candidateId: string,
    content: string,
    payload: Record<string, unknown>
  ): Promise<GenerationCarrierWriteResult> {
    if (!session.work_id) {
      throw new AgentTaskCandidateInvalidError('剧情/角色候选缺少作品归属');
    }
    const result = await this.dataSource.transaction(async (manager) => {
      const work = await manager.getRepository(WorkEntity).findOneBy({
        id: session.work_id!,
        author_id: authorId
      });
      if (!work) throw new AgentTaskCandidateInvalidError('作品不存在或不属于当前作者');

      const repo = manager.getRepository(AiTaskEntity);
      const task = repo.create();
      task.id = randomUUID();
      task.idempotency_key = `agent-task-candidate:${candidateId}`;
      task.work_id = session.work_id;
      task.chapter_id = null;
      task.scope = session.scope === 'plot' ? 'plot' : 'character';
      task.tool = session.scope === 'plot' ? 'plot_generate' : 'character_generate';
      task.agent_id = session.agent_id;
      task.input_summary = {
        agent_task_candidate_id: candidateId,
        source_message_id: payload.source_message_id ?? null,
        source_turn_no: payload.source_turn_no ?? null,
        channel_at_generation: payload.channel_at_generation ?? null,
        content,
        context: session.context ?? {}
      };
      task.base_version = 0;
      task.status = 'succeeded';
      task.event_seq = 0;
      task.result_revision_set_id = null;
      task.error = null;
      task.attempts = 0;
      task.created_by = authorId;
      await manager.save(task);

      await this.auditService?.record(
        authorId,
        'ai_task_create',
        'ai_task',
        task.id,
        {
          tool: task.tool,
          scope: task.scope,
          source: 'agent_task_candidate',
          agent_task_candidate_id: candidateId
        },
        session.work_id ?? undefined
      );
      return { ai_task_id: task.id };
    });
    return result;
  }
}
