// D-6 作者级信任自动标设置服务单测（真实 PostgreSQL）
// 覆盖：默认 off（无记录不落库）、写入/读取、同值幂等不重复审计、
//      列级写入不覆盖站点设置与功能设置、作者隔离。
import { randomUUID } from 'node:crypto';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { AuthorEntity } from '../database/author.entity';
import { AuditService } from '../revision/audit.service';
import { FeatureSettingsService } from '../feature-settings/feature-settings.service';
import { SiteConfigService } from '../site-config/site-config.service';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { KnowledgeSettingsService } from './knowledge-settings.service';

let fixture: WritingFixture;
let service: KnowledgeSettingsService;

beforeEach(async () => {
  fixture = await createWritingFixture();
  service = new KnowledgeSettingsService(fixture.dataSource, new AuditService(fixture.dataSource));
});

afterEach(() => destroyWritingFixture(fixture));

describe('KnowledgeSettingsService', () => {
  it('无记录时返回默认 off，且不落库', async () => {
    expect(await service.get(fixture.authorId)).toEqual({ trust_auto_tag: false });
    const rows = await fixture.dataSource.query('SELECT 1 FROM site_config WHERE author_id = $1', [fixture.authorId]);
    expect(rows).toHaveLength(0);
  });

  it('写入 on 后可读回，并写审计（key/old/new）', async () => {
    expect(await service.update(fixture.authorId, { trust_auto_tag: true })).toEqual({ trust_auto_tag: true });
    expect(await service.get(fixture.authorId)).toEqual({ trust_auto_tag: true });

    const audits = await fixture.dataSource.query<{ action: string; target_type: string; detail: unknown }[]>(
      'SELECT action, target_type, detail FROM audit_logs WHERE actor_id = $1 ORDER BY created_at',
      [fixture.authorId]
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      action: 'knowledge_settings_update',
      target_type: 'site_config',
      detail: { key: 'settings.knowledge.trust_auto_tag', old: false, new: true }
    });
  });

  it('同值重复写入幂等，不产生新审计', async () => {
    await service.update(fixture.authorId, { trust_auto_tag: true });
    await service.update(fixture.authorId, { trust_auto_tag: true });

    const audits = await fixture.dataSource.query(
      "SELECT 1 FROM audit_logs WHERE action = 'knowledge_settings_update' AND actor_id = $1",
      [fixture.authorId]
    );
    expect(audits).toHaveLength(1);
    expect(await service.get(fixture.authorId)).toEqual({ trust_auto_tag: true });
  });

  it('列级写入不覆盖站点设置与功能设置', async () => {
    const siteConfig = new SiteConfigService(fixture.dataSource);
    await siteConfig.updateConfig(fixture.authorId, { site_name: '我的创作站-保留' });
    const featureSettings = new FeatureSettingsService(fixture.dataSource, new AuditService(fixture.dataSource));
    await featureSettings.update(fixture.authorId, { values: { 'writing.autosave_delay_ms': 800 } });

    await service.update(fixture.authorId, { trust_auto_tag: true });

    expect((await siteConfig.getConfig(fixture.authorId)).site_name).toBe('我的创作站-保留');
    expect(await featureSettings.getEffectiveValue(fixture.authorId, 'writing.autosave_delay_ms')).toBe(800);
    expect(await service.get(fixture.authorId)).toEqual({ trust_auto_tag: true });
  });

  it('作者隔离：他人写入不影响本人，读取各自默认值', async () => {
    const authors = fixture.dataSource.getRepository(AuthorEntity);
    const other = await authors.save(authors.create({
      id: randomUUID(),
      email: `kb-settings-${randomUUID()}@example.com`,
      display_name: 'Other Author',
      password_hash: 'not-used'
    }));

    await service.update(other.id, { trust_auto_tag: true });

    expect(await service.get(other.id)).toEqual({ trust_auto_tag: true });
    expect(await service.get(fixture.authorId)).toEqual({ trust_auto_tag: false });
  });
});
