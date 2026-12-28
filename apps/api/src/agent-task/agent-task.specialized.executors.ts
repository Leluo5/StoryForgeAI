import type { Type } from '@nestjs/common';
import type { ModuleRef } from '@nestjs/core';
import type { CollabRoleField } from '@storyforge/contracts';
import { CollabTaskService } from '../collab/collab-task.service';
import { WorkflowRunService } from '../workflow/workflow-run.service';
import { CharacterMapService } from '../character/character-map.service';
import { KnowledgeJobService } from '../knowledge/jobs.processor';
import type { AgentTaskSpecializedExecutorHandlers } from './agent-task.specialized-bridge';

/**
 * 专用任务执行器真实装配（P2-3）。
 * 通过 ModuleRef 非严格模式懒解析既有服务，避免 AgentTaskModule 与
 * Collab / Workflow / Character / Knowledge 模块形成静态循环依赖。
 */
export function createAgentTaskSpecializedExecutors(moduleRef: ModuleRef): AgentTaskSpecializedExecutorHandlers {
  const resolve = <T>(type: Type<T>): T => moduleRef.get(type, { strict: false });

  return {
    async createRoleProfileTask(authorId, workId, input) {
      const collab = resolve(CollabTaskService);
      return collab.createRoleProfileTask(authorId, workId, {
        character_id: input.character_id,
        fields: input.fields as CollabRoleField[],
        instruction: input.instruction,
        idempotencyKey: input.idempotencyKey
      });
    },
    async runWorkflow(authorId, workflowId, options) {
      const workflow = resolve(WorkflowRunService);
      return workflow.runWorkflow(authorId, workflowId, options);
    },
    async generateCharacterMap(authorId, workId) {
      const characterMap = resolve(CharacterMapService);
      return characterMap.generate(authorId, workId);
    },
    async createKnowledgeJob(input) {
      const knowledgeJobs = resolve(KnowledgeJobService);
      return knowledgeJobs.createJob(input);
    }
  };
}
