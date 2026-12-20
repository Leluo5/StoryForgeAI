import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

// 知识库工具的作者级执行 Agent 绑定（接口契约 §5.7.6 · 步 3）
// ai_tools.agent_id 是跨作者共享的全局单值，无法按作者隔离；本表以 (author_id, tool_id) 唯一。
// agent_id 为空表示作者显式解绑：解析时遮蔽 ai_tools.agent_id 的 legacy 全局兜底。
@Entity('knowledge_tool_bindings')
export class KnowledgeToolBindingEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  // 绑定所属作者（仅本人可见/可改）
  @Column({ type: 'uuid' }) author_id!: string;
  // 工具标识（对齐 ai_tools.tool_id，如 kb.structure）
  @Column({ type: 'varchar', length: 40 }) tool_id!: string;
  // 执行 Agent（ON DELETE SET NULL；为空表示显式解绑）
  @Column({ type: 'uuid', nullable: true }) agent_id!: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at!: Date;
}
