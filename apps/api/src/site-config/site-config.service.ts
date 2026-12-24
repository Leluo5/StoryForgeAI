import { InjectDataSource } from '@nestjs/typeorm';
import { Injectable, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm';
import { randomUUID } from 'node:crypto';
import type {
  PlatformCredentials,
  SiteConfigResponse,
  UpdateSiteConfigRequest
} from '@storyforge/contracts';
import { SiteConfigEntity } from '../database/site-config.entity';
import { env } from '../config/env';
import { CredentialCrypto } from './credential-crypto';
import { decryptPlatformSecrets, encryptLlmSecrets, encryptPlatformSecrets } from './credential-fields';

// F4 作者级站点设置：每个作者一条 site_config，作者登录即可访问自己的后台，无独立认证。
// 站点设置含 llm_config 与 platform_credentials（jsonb），写入接受完整值（含 api_key/pat）。
// 06 域 T1.1（D-2=B）：读取一律脱敏——只回传非密钥字段与 *_configured 布尔位，密钥原值任何端点都不可回读。
// 消费方（coze/flowise channel、fastgpt client、collab-readiness）走 getPlatformCredentials 内部读取完整值，
// 与响应脱敏互不影响；env 兜底逻辑保持不变。
const DEFAULT_SITE_NAME = '我的创作站';

/** 是否已配置（非空字符串即视为已配置；密文与明文都满足） */
function isConfigured(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

/** 实体 → 读取响应（脱敏）：密钥字段只留配置状态，不回传原值 */
function toResponse(entity: SiteConfigEntity): SiteConfigResponse {
  const llm = (entity.llm_config ?? {}) as Record<string, unknown>;
  const platform = (entity.platform_credentials ?? {}) as Record<string, Record<string, unknown>>;
  const coze = platform.coze ?? {};
  const flowise = platform.flowise ?? {};
  const fastgpt = platform.fastgpt ?? {};
  const n8n = platform.n8n ?? {};
  return {
    site_name: entity.site_name,
    site_description: entity.site_description,
    theme: entity.theme === 'dark' ? 'dark' : 'light',
    llm_config: {
      ...(nonEmpty(llm.base_url) ? { base_url: llm.base_url as string } : {}),
      ...(nonEmpty(llm.model) ? { model: llm.model as string } : {}),
      api_key_configured: isConfigured(llm.api_key)
    },
    platform_credentials: {
      ...(platform.coze
        ? {
            coze: {
              ...(nonEmpty(coze.base_url) ? { base_url: coze.base_url as string } : {}),
              pat_configured: isConfigured(coze.pat)
            }
          }
        : {}),
      ...(platform.flowise
        ? {
            flowise: {
              ...(nonEmpty(flowise.base_url) ? { base_url: flowise.base_url as string } : {}),
              api_key_configured: isConfigured(flowise.api_key)
            }
          }
        : {}),
      ...(platform.fastgpt
        ? {
            fastgpt: {
              ...(nonEmpty(fastgpt.base_url) ? { base_url: fastgpt.base_url as string } : {}),
              ...(nonEmpty(fastgpt.dataset_id) ? { dataset_id: fastgpt.dataset_id as string } : {}),
              api_key_configured: isConfigured(fastgpt.api_key)
            }
          }
        : {}),
      ...(platform.n8n
        ? {
            n8n: {
              ...(nonEmpty(n8n.webhook_url) ? { webhook_url: n8n.webhook_url as string } : {}),
              token_configured: isConfigured(n8n.token)
            }
          }
        : {})
    }
  };
}

@Injectable()
export class SiteConfigService {
  /** 06 域 T1.2（D-2=B）：密钥字段落库前做应用层加密，消费方读取时解密；未配置密钥时原样透传 */
  private readonly crypto: CredentialCrypto;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Optional() crypto: CredentialCrypto = CredentialCrypto.fromEnv(env)
  ) {
    this.crypto = crypto;
  }

  /** 读取作者站点设置；无记录返回默认值（不落库，读时生成） */
  async getConfig(authorId: string): Promise<SiteConfigResponse> {
    const entity = await this.dataSource.getRepository(SiteConfigEntity).findOneBy({ author_id: authorId });
    if (!entity) {
      return {
        site_name: DEFAULT_SITE_NAME,
        site_description: '',
        theme: 'light',
        llm_config: { api_key_configured: false },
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
      // T1.2：密钥字段加密后再落库；已加密的旧值保持不变（幂等）
      patch.llm_config = encryptLlmSecrets(
        { ...(existing?.llm_config ?? {}), ...input.llm_config },
        this.crypto
      );
    }
    if (input.platform_credentials !== undefined) {
      const merged = { ...(existing?.platform_credentials ?? {}) };
      for (const [platform, creds] of Object.entries(input.platform_credentials)) {
        if (creds && typeof creds === 'object') {
          const existingPlatform = (merged[platform] ?? {}) as Record<string, unknown>;
          merged[platform] = { ...existingPlatform, ...creds };
        }
      }
      patch.platform_credentials = encryptPlatformSecrets(merged, this.crypto);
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

  /** 供消费方（channel/client）查平台凭据：内部解密后返回完整值；无记录返回 {}，由消费方 env 兜底 */
  async getPlatformCredentials(authorId: string): Promise<PlatformCredentials> {
    const entity = await this.dataSource.getRepository(SiteConfigEntity).findOneBy({ author_id: authorId });
    if (!entity) return {};
    return decryptPlatformSecrets(
      (entity.platform_credentials ?? {}) as Record<string, unknown>,
      this.crypto
    ) as PlatformCredentials;
  }
}
