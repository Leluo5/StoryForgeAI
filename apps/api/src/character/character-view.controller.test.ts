import { describe, expect, it, vi } from 'vitest';
import { createCharacterViewRequestSchema } from '@storyforge/contracts';
import { CharacterViewController } from './character-view.controller';
import type { CharacterViewService } from './character-view.service';
import type { CharacterGraphSseService } from './character-graph.sse';
import type { AuthenticatedRequest } from '../common/http';

// T2.1：视图创建契约的 auto_add_active 由控制器透传到已支持的服务层（不连 DB，纯单测）。
// 覆盖「旧客户端不传 → 默认 true 行为不变 + 显式 false 透传 + members 仍按需追加」。

function makeRequest(authorId = 'author-1'): AuthenticatedRequest {
  return { author: { id: authorId }, requestId: 'req-1' } as unknown as AuthenticatedRequest;
}

function makeController(): { controller: CharacterViewController; views: CharacterViewService } {
  const views = {
    create: vi.fn(async () => ({ id: 'view-1', name: '视图' })),
    addMember: vi.fn(async () => 0)
  } as unknown as CharacterViewService;
  const controller = new CharacterViewController(views, {} as CharacterGraphSseService);
  return { controller, views };
}

describe('CharacterViewController 视图创建参数（T2.1）', () => {
  it('未传 auto_add_active → 契约默认 true，控制器原样透传', async () => {
    const { controller, views } = makeController();
    const input = createCharacterViewRequestSchema.parse({ name: '视图' });

    const res = await controller.create(makeRequest(), 'work-1', input);

    expect(views.create).toHaveBeenCalledWith('author-1', 'work-1', {
      name: '视图',
      filters: {},
      auto_add_active: true
    });
    // 未传 members 时不发起成员写入（成员由 auto_add_active 在服务层决定）
    expect(views.addMember).not.toHaveBeenCalled();
    expect(res.data).toMatchObject({ id: 'view-1' });
  });

  it('显式 auto_add_active=false → 透传 false', async () => {
    const { controller, views } = makeController();
    const input = createCharacterViewRequestSchema.parse({ name: '按当前筛选', auto_add_active: false });

    await controller.create(makeRequest(), 'work-1', input);

    expect(views.create).toHaveBeenCalledWith('author-1', 'work-1', {
      name: '按当前筛选',
      filters: {},
      auto_add_active: false
    });
    expect(views.addMember).not.toHaveBeenCalled();
  });

  it('auto_add_active=false 且 members 为空数组 → 不追加成员（成员隔离）', async () => {
    const { controller, views } = makeController();
    const input = createCharacterViewRequestSchema.parse({
      name: '空视图',
      auto_add_active: false,
      members: []
    });

    await controller.create(makeRequest(), 'work-1', input);

    expect(views.addMember).not.toHaveBeenCalled();
  });

  it('同时传 members → 建视图后按 members 追加成员', async () => {
    const { controller, views } = makeController();
    const characterId = crypto.randomUUID();
    const input = createCharacterViewRequestSchema.parse({
      name: '按当前筛选',
      auto_add_active: false,
      members: [characterId]
    });

    await controller.create(makeRequest(), 'work-1', input);

    expect(views.addMember).toHaveBeenCalledWith('author-1', 'work-1', 'view-1', [characterId]);
  });
});

// 批次 3 T3.2：board 的 relation_types 按白名单映射，必须带上 is_disabled（否则 Web 契约校验失败）
describe('CharacterViewController board 关系类型（T3.2）', () => {
  it('relation_types 返回 is_disabled（停用与未停用均显式给出）', async () => {
    const views = {
      getBoard: vi.fn(async () => ({
        view: { id: 'view-1', name: '默认视图', filters: {}, version: 1, is_default: true },
        members: [],
        relations: [],
        relation_types: [
          { id: 'type-1', code: 'kinship_spouse', label: '夫妻', group_key: 'kinship', is_disabled: true },
          { id: 'type-2', code: 'rival', label: '宿敌', group_key: 'camp', is_disabled: false }
        ],
        nodes: [],
        layouts: new Map(),
        layout_ignored: 0,
        profiles: new Map()
      }))
    } as unknown as CharacterViewService;
    const controller = new CharacterViewController(views, {} as CharacterGraphSseService);

    const res = await controller.board(makeRequest(), 'work-1', 'view-1');

    expect(res.data.relation_types).toEqual([
      { id: 'type-1', code: 'kinship_spouse', label: '夫妻', group_key: 'kinship', is_disabled: true },
      { id: 'type-2', code: 'rival', label: '宿敌', group_key: 'camp', is_disabled: false }
    ]);
  });
});
