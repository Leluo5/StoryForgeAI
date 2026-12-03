import { Column, CreateDateColumn, Entity, Index, PrimaryColumn } from 'typeorm';

// M3c-5 知识库增强 · T05 标签建议表
// 结构来源：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §2.2 / §2.3
// 说明：CHECK 与外键在迁移 1762100001000-knowledge-tag-suggestion 中表达；
//       实体只做列与索引映射（synchronize: false），不参与建表。
@Entity('knowledge_entry_tag_suggestions')
// created_at DESC 无法在装饰器中表达，索引顺序在迁移中定义；此处仅声明列序。
@Index('idx_knowledge_tag_suggestion_entry', ['entry_id', 'status', 'created_at'])
@Index('idx_knowledge_tag_suggestion_owner', ['owner_id', 'created_at'])
export class KnowledgeTagSuggestionEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid' })
  entry_id!: string;

  // 冗余作者归属，用于按作者清理与统计
  @Column({ type: 'uuid' })
  owner_id!: string;

  @Column({ type: 'varchar', length: 40 })
  name!: string;

  @Column({ type: 'varchar', length: 40 })
  slug!: string;

  // theme / element / craft / mood / usage / entity / custom
  @Column({ type: 'varchar', length: 16 })
  category!: string;

  // 置信度 0-1（numeric(3,2)）；pg 驱动返回 string，视图层转 number
  @Column({ type: 'numeric', precision: 3, scale: 2 })
  confidence!: string;

  // rule / llm / both
  @Column({ type: 'varchar', length: 8 })
  source!: string;

  @Column({ type: 'varchar', length: 200, nullable: true })
  reason!: string | null;

  // pending / accepted / ignored
  @Column({ type: 'varchar', length: 16, default: 'pending' })
  status!: string;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  decided_at!: Date | null;
}
