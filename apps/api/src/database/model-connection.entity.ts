import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import type { ModelConnectionSummary } from '@storyforge/contracts';

// 模型配置中心 P1b · ai_model_connections（cURL 模型连接，与 ai_models 一对一）
// 普通 Provider 条目无此行；cURL 条目必须有此行。
// template_ciphertext 为 AES-256-GCM 密文（AAD 绑定 author_id + model_catalog_id），接口不回读。
@Entity('ai_model_connections')
export class ModelConnectionEntity {
  @PrimaryGeneratedColumn('uuid') id!: string;
  // 关联的模型目录条目（ON DELETE CASCADE，一对一唯一）
  @Column({ type: 'uuid' }) model_catalog_id!: string;
  // 模板类型：第一期只允许 curl_openai_chat
  @Column({ type: 'varchar', length: 24 }) connection_type!: string;
  // 规范化后的完整请求模板（URL/请求头/请求体/凭据）密文
  @Column({ type: 'text' }) template_ciphertext!: string;
  // 密文密钥版本（首期不自动轮换；保留为后续轮换预留）
  @Column({ type: 'smallint' }) key_version!: number;
  // 脱敏摘要：method/host/path/headers/body_fields/model/auth/has_credential
  @Column({ type: 'jsonb' }) summary!: ModelConnectionSummary;
  @CreateDateColumn({ type: 'timestamptz' }) created_at!: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at!: Date;
}
