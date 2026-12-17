import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';

// W18 T01 合并建议表（知识库强化设计-P1P2 §2.2）
// 结构来源：docs/01-产品与设计/知识库强化设计-P1P2.md §2.2；
// CHECK / 部分唯一索引在迁移 1762800001000-knowledge-merge-suggestions 中表达，
// 实体只做列映射（synchronize: false），不参与建表。
@Entity('knowledge_merge_suggestions')
@Index('idx_knowledge_merge_suggestion_author', ['author_id', 'status', 'expires_at'])
export class KnowledgeMergeSuggestionEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid' })
  author_id!: string;

  // source：被合并（较新）；target：保留（较早）
  @Column({ type: 'uuid' })
  source_entry_id!: string;

  @Column({ type: 'uuid' })
  target_entry_id!: string;

  // numeric(5,4)：pg 驱动返回 string，服务层转 number
  @Column({ type: 'numeric', precision: 5, scale: 4 })
  score!: string;

  // pending / accepted / ignored / expired
  @Column({ type: 'varchar', length: 16, default: 'pending' })
  status!: string;

  @Column({ type: 'timestamptz' })
  expires_at!: Date;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at!: Date;
}
