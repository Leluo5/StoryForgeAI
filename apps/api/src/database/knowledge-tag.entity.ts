import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn
} from 'typeorm';

// M3c-5 知识库增强 · 标签表（双域单表）
// 结构来源：docs/04-功能交付档案/M3c-5-知识库增强/02-技术方案.md §2.1 / §2.3
// 双域：scope='author'（作者级，work_id 为 NULL）/'work'（作品级，work_id 非空）；
// 系统标签只能作者域；类别见 ck_knowledge_tag_category；状态见 ck_knowledge_tag_status。
// 注意：CHECK 与部分唯一索引在迁移 1762100000000-knowledge-tag-v2 中表达，
//       实体只做列与索引映射（synchronize: false），不参与建表。
@Entity('knowledge_tags')
@Index('uq_knowledge_tag_author', ['owner_id', 'slug'], { unique: true, where: `scope = 'author'` })
@Index('uq_knowledge_tag_work', ['work_id', 'slug'], { unique: true, where: `scope = 'work'` })
@Index('idx_knowledge_tag_owner_scope', ['owner_id', 'scope', 'category', 'status'])
@Index('idx_knowledge_tag_work_status', ['work_id', 'status'])
export class KnowledgeTagEntity {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'uuid' })
  owner_id!: string;

  // author / work
  @Column({ type: 'varchar', length: 8, default: 'author' })
  scope!: string;

  @Column({ type: 'uuid', nullable: true })
  work_id!: string | null;

  // 归一化 slug（作者域 owner_id+slug、作品域 work_id+slug 唯一）
  @Column({ type: 'varchar', length: 40 })
  slug!: string;

  @Column({ type: 'varchar', length: 40 })
  name!: string;

  // theme / element / craft / mood / usage / entity / custom
  @Column({ type: 'varchar', length: 16, default: 'custom' })
  category!: string;

  @Column({ type: 'varchar', length: 200, nullable: true })
  description!: string | null;

  // 系统预置标签（仅作者域）
  @Column({ type: 'boolean', default: false })
  is_system!: boolean;

  @Column({ type: 'boolean', default: false })
  is_pinned!: boolean;

  // active / disabled / merged
  @Column({ type: 'varchar', length: 16, default: 'active' })
  status!: string;

  // 合并去向（自引用）
  @Column({ type: 'uuid', nullable: true })
  merged_into_id!: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at!: Date;
}
