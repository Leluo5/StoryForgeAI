import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

// Agent 任务浮窗 · 会话消息（技术方案 §3.2，迁移 1762800004400）
// 每个用户轮次对应一条 user 消息与一条 assistant 消息；唯一约束 (session_id, turn_no, role)。
@Entity('agent_task_messages')
export class AgentTaskMessageEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  // 所属会话（FK agent_task_sessions(id) ON DELETE CASCADE）
  @Column({ type: 'uuid' }) session_id!: string;
  // 会话内轮次序号
  @Column({ type: 'integer' }) turn_no!: number;
  // user / assistant
  @Column({ type: 'varchar', length: 16 }) role!: string;
  // 消息正文（assistant 流式结束后保留最终内容）
  @Column({ type: 'text', default: '' }) content!: string;
  // queued / running / streaming / succeeded / failed
  @Column({ type: 'varchar', length: 16 }) status!: string;
  // 本轮实际执行通道与 Agent；用户消息未执行时为空
  @Column({ type: 'varchar', length: 16, nullable: true }) channel!: string | null;
  @Column({ type: 'uuid', nullable: true }) agent_id!: string | null;
  // 模型通道生效的模型目录 ID；平台通道为空
  @Column({ type: 'uuid', nullable: true }) model_catalog_id!: string | null;
  // 结构化错误（平台限额、模型未配置等；不含凭据）
  @Column({ type: 'jsonb', nullable: true }) error!: Record<string, unknown> | null;
  // 候选引用、上下文快照、平台中断原因等
  @Column({ type: 'jsonb', default: () => "'{}'::jsonb" }) metadata!: Record<string, unknown>;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at!: Date;
}
