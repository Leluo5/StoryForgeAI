import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique
} from 'typeorm';
import { ChapterEntity } from './chapter.entity';

// M3c-6 T01：章末钩子台账
// 设计见 docs/01-产品与设计/章末钩子台账设计.md §3.1/§3.2（权威口径 v1.0，评审通过）
// 表结构由迁移 1762800000000-chapter-hooks 建立；钩子元数据独立存储，
// 保存钩子不更新 chapters.version / content_hash（§1.2 不改正文）。
// work_id 为冗余列（chapters 已有 work_id），仅作作品级查询便利（idx_chapter_hooks_work_status）。
@Entity('chapter_hooks')
@Unique('uq_chapter_hook_slot', ['chapter_id', 'slot'])
@Index('idx_chapter_hooks_chapter', ['chapter_id', 'slot'])
@Index('idx_chapter_hooks_work_status', ['work_id', 'status'])
@Index('idx_chapter_hooks_payoff', ['payoff_chapter_id'])
export class ChapterHookEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;

  // 冗余列：作品级检索与体检按 work_id 直查
  @Column({ type: 'uuid' })
  work_id!: string;

  @Column({ type: 'uuid' })
  chapter_id!: string;

  @ManyToOne(() => ChapterEntity, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'chapter_id' })
  chapter!: ChapterEntity;

  // 章内槽位 1–3；服务端分配最小空闲槽位，UNIQUE (chapter_id, slot) 在库层兜底上限
  @Column({ type: 'smallint' })
  slot!: number;

  // info_gap / crisis / emotion / twist / other（CHECK 在迁移 DDL 中）
  @Column({ type: 'varchar', length: 16 })
  hook_type!: string;

  // 弱 / 中 / 强 1–3，用于节奏体检
  @Column({ type: 'smallint' })
  strength!: number;

  // planned / planted / paid / dropped
  @Column({ type: 'varchar', length: 16, default: 'planned' })
  status!: string;

  // 计划回收章节（可跨卷）；status='paid' 时必填（CHECK 兜底）
  @Column({ type: 'uuid', nullable: true })
  payoff_chapter_id!: string | null;

  @ManyToOne(() => ChapterEntity, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'payoff_chapter_id' })
  payoffChapter!: ChapterEntity | null;

  // 作者备注 ≤500 字，不存正文，不参与搜索索引
  @Column({ type: 'varchar', length: 500, default: '' })
  note!: string;

  @Column({ type: 'uuid' })
  created_by!: string;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  created_at!: Date;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  updated_at!: Date;
}
