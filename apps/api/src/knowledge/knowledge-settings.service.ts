import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import {
  KNOWLEDGE_SETTINGS_AUDIT_ACTION,
  KNOWLEDGE_TRUST_AUTO_TAG_DEFAULT,
  KNOWLEDGE_TRUST_AUTO_TAG_KEY,
  type KnowledgeSettings,
  type UpdateKnowledgeSettingsRequest
} from '@storyforge/contracts';
import { AuditService } from '../revision/audit.service';

// D-6 作者级信任自动标设置服务（接口契约 §5.7.5、卷 G §3.5）：
// - 存储：复用作者级设置表 site_config（每作者一行、author_id 唯一）的 trust_auto_tag 布尔列，
//   只做列级读写，不触碰 site_name / llm_config / platform_credentials / feature_settings；
// - 读：无记录或未写入时返回默认 false，只读不落库；
// - 写：upsert（无记录插入，有记录只更新本列），同值重复写幂等且不产生审计；
// - 审计：仅值变化时写 target_type='site_config'，detail 记逻辑键 / old / new，不记敏感值。
// 这是作者偏好而非运行态开关：不读 runtime_flags，也不写 runtime_flags。

const AUDIT_TARGET_TYPE = 'site_config';

@Injectable()
export class KnowledgeSettingsService {
  constructor(
    @Inject(DataSource) private readonly dataSource: DataSource,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  /** 当前作者的生效设置（未写入过 → 默认 off） */
  async get(authorId: string): Promise<KnowledgeSettings> {
    const rows = (await this.dataSource.query(
      'SELECT trust_auto_tag FROM site_config WHERE author_id = $1',
      [authorId]
    )) as { trust_auto_tag: boolean }[];
    return { trust_auto_tag: rows[0]?.trust_auto_tag ?? KNOWLEDGE_TRUST_AUTO_TAG_DEFAULT };
  }

  /** 写入设置（只更新本列），返回值变化后的生效设置 */
  async update(authorId: string, input: UpdateKnowledgeSettingsRequest): Promise<KnowledgeSettings> {
    const previous = (await this.get(authorId)).trust_auto_tag;
    const next = input.trust_auto_tag;

    const rows = (await this.dataSource.query(
      `INSERT INTO site_config (id, author_id, trust_auto_tag)
       VALUES ($1, $2, $3)
       ON CONFLICT (author_id) DO UPDATE
         SET trust_auto_tag = EXCLUDED.trust_auto_tag,
             updated_at = now()
       RETURNING id, trust_auto_tag`,
      [randomUUID(), authorId, next]
    )) as { id: string; trust_auto_tag: boolean }[];

    if (previous !== next) {
      await this.audit.record(authorId, KNOWLEDGE_SETTINGS_AUDIT_ACTION, AUDIT_TARGET_TYPE, rows[0]?.id ?? null, {
        key: KNOWLEDGE_TRUST_AUTO_TAG_KEY,
        old: previous,
        new: next
      });
    }
    return { trust_auto_tag: rows[0]?.trust_auto_tag ?? next };
  }
}
