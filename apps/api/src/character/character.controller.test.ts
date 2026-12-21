import { describe, expect, it, vi } from 'vitest';
import { UnprocessableEntityException } from '@nestjs/common';
import { CharacterController } from './character.controller';
import type { CharacterService } from './character.service';
import type { AuthenticatedRequest } from '../common/http';
import type { FeatureSettingsService } from '../feature-settings/feature-settings.service';

// W28 P1 #12/#13：角色列表默认条数 / 单次上限按请求作者生效值（不连 DB，纯单测）。
// 覆盖「默认不变 + 作者覆盖生效 + 越界钳制 + 读取失败回落」。

const TOTAL = 260;

function makeItems(): Record<string, unknown>[] {
  return Array.from({ length: TOTAL }, (_, i) => ({
    id: `c-${i}`,
    name: `角色${i}`,
    aliases: [] as string[],
    status: 'active'
  }));
}

function makeRequest(authorId = 'author-1'): AuthenticatedRequest {
  return { author: { id: authorId }, requestId: 'req-1' } as unknown as AuthenticatedRequest;
}

function makeController(featureSettings: Partial<FeatureSettingsService> | null): CharacterController {
  const characters = { list: vi.fn(async () => makeItems()) } as unknown as CharacterService;
  return new CharacterController(
    characters,
    {} as never,
    {} as never,
    {} as never,
    featureSettings as FeatureSettingsService | null
  );
}

function settingsReturning(values: Record<string, unknown>): Partial<FeatureSettingsService> {
  return {
    getEffectiveValue: vi.fn(async (_authorId: string, key: string) => values[key]) as never
  };
}

describe('CharacterController 列表额度（W28 P1）', () => {
  it('未装配功能设置 → 默认 200 条（与 P0 常量一致）', async () => {
    const controller = makeController(null);
    const res = await controller.list(makeRequest(), 'work-1', {});
    expect(res.data.items).toHaveLength(200);
    expect(res.data.next_cursor).toBe('200');
  });

  it('作者覆盖默认条数 → 按生效值返回', async () => {
    const controller = makeController(
      settingsReturning({ 'character.list_default_limit': 50, 'character.list_max_limit': 500 })
    );
    const res = await controller.list(makeRequest(), 'work-1', {});
    expect(res.data.items).toHaveLength(50);
    expect(res.data.next_cursor).toBe('50');
  });

  it('作者覆盖单次上限 → limit 超出按上限拒绝，等于上限放行', async () => {
    const controller = makeController(
      settingsReturning({ 'character.list_default_limit': 50, 'character.list_max_limit': 120 })
    );
    await expect(controller.list(makeRequest(), 'work-1', { limit: '121' })).rejects.toBeInstanceOf(
      UnprocessableEntityException
    );
    const res = await controller.list(makeRequest(), 'work-1', { limit: '120' });
    expect(res.data.items).toHaveLength(120);
  });

  it('越界覆盖被钳制（默认 > 上限时按上限收敛）', async () => {
    const controller = makeController(
      settingsReturning({ 'character.list_default_limit': 900, 'character.list_max_limit': 100 })
    );
    const res = await controller.list(makeRequest(), 'work-1', {});
    expect(res.data.items).toHaveLength(100);
  });

  it('读取生效值失败 → 回落默认 200，不阻断列表', async () => {
    const controller = makeController({
      getEffectiveValue: vi.fn(async () => {
        throw new Error('db down');
      }) as never
    });
    const res = await controller.list(makeRequest(), 'work-1', {});
    expect(res.data.items).toHaveLength(200);
  });
});
