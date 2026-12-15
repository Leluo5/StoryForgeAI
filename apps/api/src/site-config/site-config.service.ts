import { InjectDataSource } from '@nestjs/typeorm';
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm';
import { randomUUID } from 'node:crypto';
import type {
  PlatformCredentials,
  SiteConfigResponse,
  UpdateSiteConfigRequest
} from '@storyforge/contracts';
import { SiteConfigEntity } from '../database/site-config.entity';

// F4 作者级站点设置：每个作者一条 site_config，作者登录即可访问自己的后台，无独立认证。
// 站点设置含 llm_config 与 platform_credentials（jsonb），用户选择完整入库含 api_key/pat（风险由用户权衡接受）。
// 消费方（coze/flowise channel、fastgpt client、collab-readiness）优先从 site_config 读凭据、env 兜底。
const DEFAULT_SITE_NAME = '我的创作站';

function toResponse(entity: SiteConfigEntity): SiteConfigResponse {
  return {
    site_name: entity.site_name,
    site_description: entity.site_description,
    theme: entity.theme === 'dark' ? 'dark' : 'light',
    llm_config: entity.llm_config as SiteConfigResponse['llm_config'],
    platform_credentials: entity.platform_credentials as SiteConfigResponse['platform_credentials']
  };
}

@Injectable()
export class SiteConfigService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** 读取作者站点设置；无记录返回默认值（不落库，读时生成） */
  async getConfig(authorId: string): Promise<SiteConfigResponse> {
    const entity = await this.dataSource.getRepository(SiteConfigEntity).findOneBy({ author_id: authorId });
    if (!entity) {
      return {
        site_name: DEFAULT_SITE_NAME,
        site_description: '',
        theme: 'light',
        llm_config: {},
        platform_credentials: {}
      };
    }
    return toResponse(entity);
  }

  /** 更新作者站点设置（事务 upsert）：无则插入，有则合并；嵌套对象逐字段合并，传入 undefined 保留原值 */
  async updateConfig(authorId: string, input: UpdateSiteConfigRequest): Promise<SiteConfigResponse> {
    const repo = this.dataSource.getRepository(SiteConfigEntity);
    const existing = await repo.findOneBy({ author_id: authorId });

    const patch: Partial<SiteConfigEntity> = {};
    if (input.site_name !== undefined) patch.site_name = input.site_name;
    if (input.site_description !== undefined) patch.site_description = input.site_description;
    if (input.theme !== undefined) patch.theme = input.theme;
    // 嵌套对象逐字段合并：传入 undefined 的键保留原值（partial 更新语义）
    if (input.llm_config !== undefined) {
      patch.llm_config = { ...(existing?.llm_config ?? {}), ...input.llm_config };
    }
    if (input.platform_credentials !== undefined) {
      const merged = { ...(existing?.platform_credentials ?? {}) };
      for (const [platform, creds] of Object.entries(input.platform_credentials)) {
        if (creds && typeof creds === 'object') {
          const existingPlatform = (merged[platform] ?? {}) as Record<string, unknown>;
          merged[platform] = { ...existingPlatform, ...creds };
        }
      }
      patch.platform_credentials = merged;
    }

    if (!existing) {
      const created = await repo.save(repo.create({ id: randomUUID(), author_id: authorId, ...patch }));
      return toResponse(created);
    }

    // W28 T02：列级 UPDATE 只写站点设置字段，不触碰 feature_settings；
    // 整实体 save 会用加载时的旧值覆盖并发的作者功能设置（技术方案 §4.2 风险 2）。
    if (Object.keys(patch).length > 0) {
      await repo.update({ author_id: authorId }, patch as QueryDeepPartialEntity<SiteConfigEntity>);
    }
    return toResponse(await repo.findOneByOrFail({ author_id: authorId }));
  }

  /** 供消费方（channel/client）查平台凭据：无记录返回 {}，由消费方 env 兜底 */
  async getPlatformCredentials(authorId: string): Promise<PlatformCredentials> {
    const entity = await this.dataSource.getRepository(SiteConfigEntity).findOneBy({ author_id: authorId });
    if (!entity) return {};
    return (entity.platform_credentials ?? {}) as PlatformCredentials;
  }
}
