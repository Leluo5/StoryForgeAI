import { HttpException } from '@nestjs/common';
import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { createWritingFixture, destroyWritingFixture, type WritingFixture } from '../../test/writing-fixture';
import { AuditService } from '../revision/audit.service';
import { SiteConfigService } from '../site-config/site-config.service';
import { FeatureSettingsService } from './feature-settings.service';

// W28 T03 功能设置服务集成测试（真实 PostgreSQL）：
// 合并与默认值、写入校验（未知/锁定/未接线/范围）、列级写入不覆盖站点设置、
// 写后缓存立即失效、删除幂等、审计 detail（key/old/new）。

let fixture: WritingFixture;
let service: FeatureSettingsService;
let siteConfig: SiteConfigService;

async function expectFailure(fn: () => Promise<unknown>, status: number, code: string): Promise<void> {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(HttpException);
    const http = error as HttpException;
    expect(http.getStatus()).toBe(status);
    expect(http.getResponse()).toMatchObject({ code });
    return;
  }
  throw new Error('预期抛出 HttpException，但调用成功');
}

beforeEach(async () => {
  fixture = await createWritingFixture();
  service = new FeatureSettingsService(fixture.dataSource, new AuditService(fixture.dataSource));
  siteConfig = new SiteConfigService(fixture.dataSource);
});

afterEach(() => destroyWritingFixture(fixture));

describe('FeatureSettingsService 读取', () => {
  it('无记录时返回 65 项默认值与空覆盖', async () => {
    const snapshot = await service.getSnapshot(fixture.authorId);
    expect(Object.keys(snapshot.values)).toHaveLength(65);
    expect(snapshot.overrides).toEqual({});
    expect(snapshot.values['writing.autosave_delay_ms']).toBe(300);
    expect(snapshot.values['interface.toast_duration_ms']).toBe(2200);
  });

  it('getEffectiveValue 返回生效值，未知键返回 undefined', async () => {
    expect(await service.getEffectiveValue(fixture.authorId, 'writing.autosave_delay_ms')).toBe(300);
    expect(await service.getEffectiveValue(fixture.authorId, 'writing.not_exist')).toBeUndefined();
  });
});

describe('FeatureSettingsService 写入', () => {
  it('写入基础键后生效值、覆盖值与审计同步更新', async () => {
    const snapshot = await service.update(fixture.authorId, {
      values: { 'writing.autosave_delay_ms': 800, 'interface.reduce_motion': true }
    });
    expect(snapshot.values['writing.autosave_delay_ms']).toBe(800);
    expect(snapshot.overrides).toEqual({
      'writing.autosave_delay_ms': 800,
      'interface.reduce_motion': true
    });

    const logs = (await fixture.dataSource.query(
      `SELECT action, target_type, target_id, detail FROM audit_logs WHERE actor_id = $1 ORDER BY created_at ASC`,
      [fixture.authorId]
    )) as { action: string; target_type: string; target_id: string; detail: Record<string, unknown> }[];
    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatchObject({
      action: 'feature_settings_update',
      target_type: 'site_config'
    });
    expect(logs.map((log) => log.detail)).toEqual([
      { key: 'writing.autosave_delay_ms', old: 300, new: 800 },
      { key: 'interface.reduce_motion', old: false, new: true }
    ]);
    expect(logs[0]!.target_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('任一键非法时整体不落库', async () => {
    await expectFailure(
      () =>
        service.update(fixture.authorId, {
          values: { 'writing.autosave_delay_ms': 800, 'writing.knowledge_page_size': 1 }
        }),
      422,
      'FEATURE_SETTING_INVALID'
    );
    const rows = (await fixture.dataSource.query(
      'SELECT feature_settings FROM site_config WHERE author_id = $1',
      [fixture.authorId]
    )) as { feature_settings: Record<string, unknown> }[];
    expect(rows[0]?.feature_settings ?? {}).toEqual({});
  });

  it('未知 / 锁定项分别返回 422 / 409，已接线高级项可写入', async () => {
    await expectFailure(
      () => service.update(fixture.authorId, { values: { 'writing.not_exist': 1 } }),
      422,
      'FEATURE_SETTING_UNKNOWN'
    );
    await expectFailure(
      () => service.update(fixture.authorId, { values: { 'character.alias_max': 3 } }),
      409,
      'FEATURE_SETTING_READONLY'
    );
    // W28 知识库作者上下文批次接线后：分块大小已是 active，可正常写入
    const snapshot = await service.update(fixture.authorId, {
      values: { 'knowledge.chunk_size': 4000 },
      advanced: true
    });
    expect(snapshot.values['knowledge.chunk_size']).toBe(4000);
  });

  it('写入不覆盖站点设置，站点设置更新也不覆盖功能设置', async () => {
    await siteConfig.updateConfig(fixture.authorId, { site_name: '我的创作站', theme: 'dark' });
    await service.update(fixture.authorId, { values: { 'writing.autosave_delay_ms': 900 } });
    await siteConfig.updateConfig(fixture.authorId, { site_description: '写作台' });

    const rows = (await fixture.dataSource.query(
      'SELECT site_name, site_description, theme, feature_settings FROM site_config WHERE author_id = $1',
      [fixture.authorId]
    )) as {
      site_name: string;
      site_description: string;
      theme: string;
      feature_settings: Record<string, unknown>;
    }[];
    expect(rows[0]).toMatchObject({
      site_name: '我的创作站',
      site_description: '写作台',
      theme: 'dark',
      feature_settings: { 'writing.autosave_delay_ms': 900 }
    });
  });

  it('写后本实例缓存立即失效', async () => {
    await service.getSnapshot(fixture.authorId);
    await service.update(fixture.authorId, { values: { 'writing.autosave_delay_ms': 700 } });
    expect((await service.getSnapshot(fixture.authorId)).values['writing.autosave_delay_ms']).toBe(700);

    // 缓存期内直接改库不会立即反映，invalidate 后重读
    await fixture.dataSource.query(
      `UPDATE site_config SET feature_settings = '{"writing.autosave_delay_ms": 1200}'::jsonb WHERE author_id = $1`,
      [fixture.authorId]
    );
    expect((await service.getSnapshot(fixture.authorId)).values['writing.autosave_delay_ms']).toBe(700);
    service.invalidate(fixture.authorId);
    expect((await service.getSnapshot(fixture.authorId)).values['writing.autosave_delay_ms']).toBe(1200);
  });
});

describe('FeatureSettingsService 删除覆盖', () => {
  it('删除后回默认，重复删除幂等且不新增审计', async () => {
    await service.update(fixture.authorId, { values: { 'writing.autosave_delay_ms': 800 } });
    const removed = await service.remove(fixture.authorId, 'writing.autosave_delay_ms');
    expect(removed.values['writing.autosave_delay_ms']).toBe(300);
    expect(removed.overrides).toEqual({});

    const again = await service.remove(fixture.authorId, 'writing.autosave_delay_ms');
    expect(again.overrides).toEqual({});

    const logs = (await fixture.dataSource.query(
      `SELECT action FROM audit_logs WHERE actor_id = $1 ORDER BY created_at ASC`,
      [fixture.authorId]
    )) as { action: string }[];
    expect(logs.filter((log) => log.action === 'feature_settings_delete')).toHaveLength(1);
  });

  it('锁定项删除返回 409，未知键返回 422', async () => {
    await expectFailure(
      () => service.remove(fixture.authorId, 'character.alias_max'),
      409,
      'FEATURE_SETTING_READONLY'
    );
    await expectFailure(() => service.remove(fixture.authorId, 'writing.not_exist'), 422, 'FEATURE_SETTING_UNKNOWN');
  });
});
