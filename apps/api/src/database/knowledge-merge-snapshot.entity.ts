import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, UpdateDateColumn } from 'typeorm';

// W18 T02 合并快照表（知识库强化设计-P1P2 §2.1 / §2.3）
// 列映射 only（synchronize: false）；索引与唯一约束在迁移 1762800001200 中表达。
// snapshot 结构见 merge-actions.service.ts 的 MergeSnapshotData：
//   来源条目全量字段 + 迁移清单（source_tag_ids / preexisting_target_tag_ids / source_ref_ids / source_link_ids）。
@Entity('knowledge_merge_snapshots')
@Index('uq_knowledge_merge_snapshot_suggestion', ['suggestion_id'], { unique: true })
@Index('idx_knowledge_merge_snapshot_target', ['author_id', 'target_entry_id', 'undo_expires_at'])
export class KnowledgeMergeSnapshotEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid' })
  suggestion_id!: string;

  @Column({ type: 'uuid' })
  author_id!: string;

  // 不建外键：来源条目彻底删除后快照仍需留存（撤销时返回 409）
  @Column({ type: 'uuid' })
  source_entry_id!: string;

  @Column({ type: 'uuid' })
  target_entry_id!: string;

  @Column({ type: 'jsonb' })
  snapshot!: Record<string, unknown>;

  @Column({ type: 'timestamptz' })
  merged_at!: Date;

  @Column({ type: 'timestamptz' })
  undo_expires_at!: Date;

  @Column({ type: 'timestamptz', nullable: true })
  undone_at!: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at!: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updated_at!: Date;
}
