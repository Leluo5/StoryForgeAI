import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

// Agent 任务浮窗 · 任务会话（技术方案 §3.1，迁移 1762800004400）
// 一次任务一会话；首次发送时才创建。agent_locked_at 非空后不能更换 Agent。
@Entity('agent_task_sessions')
export class AgentTaskSessionEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  // 作者隔离：会话、消息、候选、事件一律按 author_id 过滤
  @Column({ type: 'uuid' }) author_id!: string;
  // 作品/章节归属按任务作用域校验；workflow_run 等任务可为空
  @Column({ type: 'uuid', nullable: true }) work_id!: string | null;
  @Column({ type: 'uuid', nullable: true }) chapter_id!: string | null;
  // 任务作用域：chapter / editor / plot / character / role_profile / workflow_run / character_map / knowledge_job
  @Column({ type: 'varchar', length: 24 }) scope!: string;
  // 发起入口：editor / workbench / plot / character / knowledge
  @Column({ type: 'varchar', length: 32 }) entry!: string;
  // 当前 Agent（首次发送后锁定；FK ai_agents(id) ON DELETE RESTRICT）
  @Column({ type: 'uuid' }) agent_id!: string;
  // 首次发送时间；非空表示 Agent 已锁定
  @Column({ type: 'timestamptz', nullable: true }) agent_locked_at!: Date | null;
  // 当前生效通道：platform / model
  @Column({ type: 'varchar', length: 16, default: 'platform' }) channel!: string;
  // 通道来源：default_platform / manual_platform / manual_model / quota_fallback
  @Column({ type: 'varchar', length: 24, default: 'default_platform' }) channel_source!: string;
  // 平台会话标识（Coze conversation_id / Flowise sessionId 等）
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" }) platform_session_ref!: Record<string, unknown>;
  // 可见可编辑的任务上下文快照；不改变原作品数据
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" }) context!: Record<string, unknown>;
  // 会话状态：running / idle / failed / cancelled
  @Column({ type: 'varchar', length: 16, default: 'idle' }) status!: string;
  // 最近轮次号
  @Column({ type: 'integer', default: 0 }) last_turn_no!: number;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at!: Date;
}
