import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

// Agent 任务浮窗 · 会话事件（技术方案 §3.4，迁移 1762800004400）
// seq 在会话内单调；唯一约束 (session_id, seq)。SSE 客户端按 after 游标补取缺失事件。
@Entity('agent_task_events')
export class AgentTaskEventEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  // 所属会话（FK agent_task_sessions(id) ON DELETE CASCADE）
  @Column({ type: 'uuid' }) session_id!: string;
  // 会话内单调序号（事务内锁会话行后分配）
  @Column({ type: 'integer' }) seq!: number;
  // message_delta / message_completed / turn_failed / channel_switched /
  // channel_fallback / candidate_created / candidate_confirmed / session_status
  @Column({ type: 'varchar', length: 32 }) type!: string;
  // 事件内容；不含凭据
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" }) payload!: Record<string, unknown>;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
}
