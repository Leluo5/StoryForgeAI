import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

// Agent 任务浮窗 · 候选（技术方案 §3.3 / §6.3，迁移 1762800004400）
// 候选分为生成任务候选（generation）与专用任务执行前草案（specialized_draft）。
@Entity('agent_task_candidates')
export class AgentTaskCandidateEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  // 来源会话与助手消息
  @Column({ type: 'uuid' }) session_id!: string;
  @Column({ type: 'uuid' }) source_message_id!: string;
  // 生成方式：convert（转换当前输出）/ rerun（重新调用 Agent）
  @Column({ type: 'varchar', length: 16 }) mode!: string;
  // generation / specialized_draft
  @Column({ type: 'varchar', length: 24 }) kind!: string;
  // 候选归属的任务类型
  @Column({ type: 'varchar', length: 24 }) scope!: string;
  // 候选内容或专用任务草案；不包含凭据
  @Column({ type: 'jsonb' }) payload!: Record<string, unknown>;
  // pending / confirmed / failed
  @Column({ type: 'varchar', length: 16, default: 'pending' }) status!: string;
  // 生成任务候选关联的既有 AI 任务与修订候选
  @Column({ type: 'uuid', nullable: true }) ai_task_id!: string | null;
  @Column({ type: 'uuid', nullable: true }) revision_set_id!: string | null;
  // 专用任务提交后的执行器引用（如 Job ID、工作流运行 ID）
  @Column({ type: 'jsonb', nullable: true }) submission_ref!: Record<string, unknown> | null;
  // 确认人与确认时间（可追溯到来源会话、来源消息与确认人）
  @Column({ type: 'uuid', nullable: true }) confirmed_by!: string | null;
  @Column({ type: 'timestamptz', nullable: true }) confirmed_at!: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at!: Date;
}
