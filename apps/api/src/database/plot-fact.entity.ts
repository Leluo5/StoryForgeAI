import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn
} from 'typeorm';
import { WorkEntity } from './work.entity';
import { ChapterEntity } from './chapter.entity';

// M3c-6 T05：读者信息差地图 —— 事实登记册
// 设计见 docs/01-产品与设计/读者信息差地图设计.md §4.1（权威口径 v1.0，评审通过）
// 表结构由迁移 1762800000100-plot-facts 建立；事实独立存储，
// 不更新 chapters.version / content_hash（§1.2 不改正文）。
// work_id 为冗余列（chapters 已有 work_id），作品级检索按 work_id 直查。
@Entity('plot_facts')
export class PlotFactEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;

  // 冗余列：作品级检索按 work_id 直查
  @Column({ type: 'uuid' })
  work_id!: string;

  @ManyToOne(() => WorkEntity, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'work_id' })
  work!: WorkEntity;

  // 事实标题 ≤100 字（作者显式登记的最小单位，不等同于世界观设定）
  @Column({ type: 'varchar', length: 100 })
  title!: string;

  // 摘要 ≤500 字，写明「谁知道」口径
  @Column({ type: 'varchar', length: 500, default: '' })
  summary!: string;

  // 计划向读者揭示的章节；章节删除时置空（FK ON DELETE SET NULL）
  @Column({ type: 'uuid', nullable: true })
  planned_reveal_chapter_id!: string | null;

  @ManyToOne(() => ChapterEntity, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'planned_reveal_chapter_id' })
  plannedRevealChapter!: ChapterEntity | null;

  // active / archived；归档不占 50 条额度（CHECK 在迁移 DDL 中）
  @Column({ type: 'varchar', length: 16, default: 'active' })
  status!: string;

  @Column({ type: 'uuid' })
  created_by!: string;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  created_at!: Date;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  updated_at!: Date;
}

// 索引装饰器需在实体类上声明（TypeORM metadata 读取）；plot_facts 查询主走 work_id

