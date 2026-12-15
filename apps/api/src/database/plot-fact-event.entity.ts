import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn
} from 'typeorm';
import { PlotFactEntity } from './plot-fact.entity';
import { ChapterEntity } from './chapter.entity';
import { CharacterEntity } from './character.entity';

// M3c-6 T05：读者信息差地图 —— 知情事件
// 设计见 docs/01-产品与设计/读者信息差地图设计.md §4.2（权威口径 v1.0，评审通过）
// 表结构由迁移 1762800000100-plot-facts 建立。
// 事件独立存储；删除事件后重新推导知识状态，不缓存（§4.3 / §5.2 末尾）。
// 角色外键 ON DELETE RESTRICT：有知情事件的角色不允许硬删（§4.2 末段），避免历史被级联清空。
@Entity('plot_fact_events')
@Index('idx_plot_fact_events_fact', ['fact_id', 'chapter_id', 'created_at'])
@Index('idx_plot_fact_events_work', ['work_id', 'created_at'])
@Index('idx_plot_fact_events_character', ['character_id', 'chapter_id'])
export class PlotFactEventEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;

  // 冗余列：作品级检索按 work_id 直查
  @Column({ type: 'uuid' })
  work_id!: string;

  @Column({ type: 'uuid' })
  fact_id!: string;

  @ManyToOne(() => PlotFactEntity, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'fact_id' })
  fact!: PlotFactEntity;

  @Column({ type: 'uuid' })
  chapter_id!: string;

  @ManyToOne(() => ChapterEntity, { onDelete: 'CASCADE', nullable: false })
  @JoinColumn({ name: 'chapter_id' })
  chapter!: ChapterEntity;

  // reader_learn 时为 NULL（CHECK 在迁移 DDL 中）；其余事件必填
  @Column({ type: 'uuid', nullable: true })
  character_id!: string | null;

  @ManyToOne(() => CharacterEntity, { onDelete: 'RESTRICT', nullable: true })
  @JoinColumn({ name: 'character_id' })
  character!: CharacterEntity | null;

  // reader_learn / character_learn / character_forget / character_false_belief / character_use
  @Column({ type: 'varchar', length: 24 })
  event_type!: string;

  // 备注 ≤200 字，不参与搜索索引
  @Column({ type: 'varchar', length: 200, default: '' })
  note!: string;

  @Column({ type: 'uuid' })
  created_by!: string;

  @Column({ type: 'timestamptz', default: () => 'now()' })
  created_at!: Date;
}
