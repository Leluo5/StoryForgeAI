import type { MigrationInterface, QueryRunner } from 'typeorm';

// Agent 任务浮窗 P0 · 四表（技术方案 §3）
//   agent_task_sessions    任务会话（一次任务一会话；agent_locked_at 标记首次发送锁定 Agent）
//   agent_task_messages    会话消息（每轮 user + assistant 各一条；唯一约束 (session_id, turn_no, role)）
//   agent_task_candidates  候选（生成任务候选 / 专用任务执行前草案；记录确认人）
//   agent_task_events      会话事件（seq 单调，唯一约束 (session_id, seq)，供 SSE after 续传）
// 会话在首次发送时创建；未发送的预填窗口不写库。
export class AgentTaskWindow1762800004400 implements MigrationInterface {
  name = 'AgentTaskWindow1762800004400';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "agent_task_sessions" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "author_id" uuid NOT NULL REFERENCES "authors"("id") ON DELETE CASCADE,
        "work_id" uuid NULL REFERENCES "works"("id") ON DELETE CASCADE,
        "chapter_id" uuid NULL REFERENCES "chapters"("id") ON DELETE SET NULL,
        "scope" character varying(24) NOT NULL,
        "entry" character varying(32) NOT NULL,
        "agent_id" uuid NOT NULL REFERENCES "ai_agents"("id") ON DELETE RESTRICT,
        "agent_locked_at" timestamptz NULL,
        "channel" character varying(16) NOT NULL DEFAULT 'platform',
        "channel_source" character varying(24) NOT NULL DEFAULT 'default_platform',
        "platform_session_ref" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "context" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "status" character varying(16) NOT NULL DEFAULT 'idle',
        "last_turn_no" integer NOT NULL DEFAULT 0,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_agent_task_sessions" PRIMARY KEY ("id"),
        CONSTRAINT "ck_agent_task_sessions_scope" CHECK ("scope" IN (
          'chapter', 'editor', 'plot', 'character', 'role_profile', 'workflow_run', 'character_map', 'knowledge_job'
        )),
        CONSTRAINT "ck_agent_task_sessions_entry" CHECK ("entry" IN ('editor', 'workbench', 'plot', 'character', 'knowledge')),
        CONSTRAINT "ck_agent_task_sessions_channel" CHECK ("channel" IN ('platform', 'model')),
        CONSTRAINT "ck_agent_task_sessions_channel_source" CHECK ("channel_source" IN (
          'default_platform', 'manual_platform', 'manual_model', 'quota_fallback'
        )),
        CONSTRAINT "ck_agent_task_sessions_status" CHECK ("status" IN ('running', 'idle', 'failed', 'cancelled')),
        CONSTRAINT "ck_agent_task_sessions_last_turn_no" CHECK ("last_turn_no" >= 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_agent_task_sessions_author_updated" ON "agent_task_sessions" ("author_id", "updated_at" DESC)`
    );
    await queryRunner.query(
      `CREATE INDEX "idx_agent_task_sessions_work_scope" ON "agent_task_sessions" ("work_id", "scope")`
    );

    await queryRunner.query(`
      CREATE TABLE "agent_task_messages" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "session_id" uuid NOT NULL REFERENCES "agent_task_sessions"("id") ON DELETE CASCADE,
        "turn_no" integer NOT NULL,
        "role" character varying(16) NOT NULL,
        "content" text NOT NULL DEFAULT '',
        "status" character varying(16) NOT NULL,
        "channel" character varying(16) NULL,
        "agent_id" uuid NULL REFERENCES "ai_agents"("id") ON DELETE SET NULL,
        "model_catalog_id" uuid NULL REFERENCES "ai_models"("id") ON DELETE SET NULL,
        "error" jsonb NULL,
        "metadata" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_agent_task_messages" PRIMARY KEY ("id"),
        CONSTRAINT "uq_agent_task_messages_turn" UNIQUE ("session_id", "turn_no", "role"),
        CONSTRAINT "ck_agent_task_messages_role" CHECK ("role" IN ('user', 'assistant')),
        CONSTRAINT "ck_agent_task_messages_status" CHECK ("status" IN ('queued', 'running', 'streaming', 'succeeded', 'failed')),
        CONSTRAINT "ck_agent_task_messages_channel" CHECK ("channel" IS NULL OR "channel" IN ('platform', 'model')),
        CONSTRAINT "ck_agent_task_messages_turn_no" CHECK ("turn_no" > 0)
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_agent_task_messages_session_turn" ON "agent_task_messages" ("session_id", "turn_no")`
    );

    await queryRunner.query(`
      CREATE TABLE "agent_task_candidates" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "session_id" uuid NOT NULL REFERENCES "agent_task_sessions"("id") ON DELETE CASCADE,
        "source_message_id" uuid NOT NULL REFERENCES "agent_task_messages"("id") ON DELETE CASCADE,
        "mode" character varying(16) NOT NULL,
        "kind" character varying(24) NOT NULL,
        "scope" character varying(24) NOT NULL,
        "payload" jsonb NOT NULL,
        "status" character varying(16) NOT NULL DEFAULT 'pending',
        "ai_task_id" uuid NULL REFERENCES "ai_tasks"("id") ON DELETE SET NULL,
        "revision_set_id" uuid NULL REFERENCES "revision_sets"("id") ON DELETE SET NULL,
        "submission_ref" jsonb NULL,
        "confirmed_by" uuid NULL REFERENCES "authors"("id") ON DELETE SET NULL,
        "confirmed_at" timestamptz NULL,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_agent_task_candidates" PRIMARY KEY ("id"),
        CONSTRAINT "ck_agent_task_candidates_mode" CHECK ("mode" IN ('convert', 'rerun')),
        CONSTRAINT "ck_agent_task_candidates_kind" CHECK ("kind" IN ('generation', 'specialized_draft')),
        CONSTRAINT "ck_agent_task_candidates_scope" CHECK ("scope" IN (
          'chapter', 'editor', 'plot', 'character', 'role_profile', 'workflow_run', 'character_map', 'knowledge_job'
        )),
        CONSTRAINT "ck_agent_task_candidates_status" CHECK ("status" IN ('pending', 'confirmed', 'failed'))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_agent_task_candidates_session_created" ON "agent_task_candidates" ("session_id", "created_at" DESC)`
    );
    await queryRunner.query(
      `CREATE INDEX "idx_agent_task_candidates_source_message" ON "agent_task_candidates" ("source_message_id")`
    );

    await queryRunner.query(`
      CREATE TABLE "agent_task_events" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "session_id" uuid NOT NULL REFERENCES "agent_task_sessions"("id") ON DELETE CASCADE,
        "seq" integer NOT NULL,
        "type" character varying(32) NOT NULL,
        "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_agent_task_events" PRIMARY KEY ("id"),
        CONSTRAINT "uq_agent_task_events_session_seq" UNIQUE ("session_id", "seq"),
        CONSTRAINT "ck_agent_task_events_seq" CHECK ("seq" > 0),
        CONSTRAINT "ck_agent_task_events_type" CHECK ("type" IN (
          'message_delta', 'message_completed', 'turn_failed', 'channel_switched',
          'channel_fallback', 'candidate_created', 'candidate_confirmed', 'session_status'
        ))
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_agent_task_events_session_seq" ON "agent_task_events" ("session_id", "seq")`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_task_events" CASCADE`);
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_task_candidates" CASCADE`);
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_task_messages" CASCADE`);
    await queryRunner.query(`DROP TABLE IF EXISTS "agent_task_sessions" CASCADE`);
  }
}
