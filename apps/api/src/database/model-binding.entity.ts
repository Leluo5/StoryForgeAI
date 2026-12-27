import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

// 模型配置中心 P1 · ai_model_bindings（模型绑定）
// 作者级配置层级：global / work / function（实例或内置功能键）/ knowledge_agent。
// 绑定只引用模型目录条目 ID；model_catalog_id 为空表示引用失效（解析按未设置处理）。
// 唯一性由部分唯一索引表达（见迁移 1762800004200），实体不声明 @Index 避免全表索引冲突。
@Entity('ai_model_bindings')
export class ModelBindingEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  // 绑定所属作者（仅本人可见/可改）
  @Column({ type: 'uuid' }) author_id!: string;
  // 作用域：global / work / function / knowledge_agent
  @Column({ type: 'varchar', length: 24 }) scope!: string;
  // 作品级与内置功能级必填；实例绑定为空
  @Column({ type: 'uuid', nullable: true }) work_id!: string | null;
  // agent / workflow / 内置功能键（chapter、plot 等）
  @Column({ type: 'varchar', length: 80, nullable: true }) function_key!: string | null;
  // Agent 或工作流实例 ID；内置功能级为空
  @Column({ type: 'uuid', nullable: true }) target_id!: string | null;
  // 引用的模型目录条目（ON DELETE SET NULL；空表示失效）
  @Column({ type: 'uuid', nullable: true }) model_catalog_id!: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at!: Date;
}
