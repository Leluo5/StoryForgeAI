// ============================================================================
// RA-4 T05 流程 A · 小说角色「提升为档案」前端入口测试
// 覆盖：
//   - 入口可见性：未建档角色显示「提升为档案」，已建档只显示「已建档」徽标
//   - 预览 → 补全 P0 → 确认提交（confirm=false → confirm=true）
//   - 预览冲突候选：可关联已有档案 / 合并到已有档案 / 仍新建
//   - 幂等回放：created=false 提示「已建档、未重复创建」
//   - 失败提示：提交 422 展示服务端文案且面板可重试
//   - 结构化模板接入：正常与降级两条渲染路径都保留提升入口
// ============================================================================

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { KnowledgeEntryDetail, PromoteNovelCharacterPreview } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import type { KnowledgeClient } from './knowledge-client';
import {
  NovelCharacterPromoteList,
  promotionIssues,
  splitPersonality,
  toNovelCharacterRows,
  type NovelCharacterRow
} from './novel-character-promote';
import { StructuredTemplate } from './structured-template';

const NOVEL_ID = '11111111-1111-4111-8111-111111111111';
const CHARACTER_ID = '22222222-2222-4222-8222-222222222222';
const PROMOTED_AT = '2026-12-21T00:00:00.000Z';
const BACKGROUND =
  '青云城出身的少年，父母早亡，由师父抚养长大；性格隐忍而护短，行事谨慎，擅长在乱世中保全身边的人。' +
  '为寻找失散的妹妹一路北上，逐渐卷入宗门与朝廷的纷争，随身带着妹妹留下的旧玉佩；' +
  '他相信只要继续走下去，总会在某个渡口与妹妹重逢。';

type PromoteMock = ReturnType<typeof vi.fn>;

function makeClient(): { client: Pick<KnowledgeClient, 'promoteNovelCharacter'>; promote: PromoteMock } {
  const promote = vi.fn();
  return {
    client: { promoteNovelCharacter: promote } as unknown as Pick<KnowledgeClient, 'promoteNovelCharacter'>,
    promote
  };
}

function previewFixture(overrides: Partial<PromoteNovelCharacterPreview> = {}): PromoteNovelCharacterPreview {
  return {
    status: 'preview',
    novel_id: NOVEL_ID,
    character_index: 0,
    snapshot: { name: '林远', description: '青云城少年', relationships: ['苏清：青梅竹马'] },
    fields: {
      name: '林远',
      identity: '',
      personality: [],
      background: '青云城少年',
      relationships: [{ target: '苏清', relation: '青梅竹马' }]
    },
    missing_fields: ['identity', 'personality', 'background'],
    candidates: [],
    current_link: null,
    tags: [],
    tag_refs: [],
    tag_scope: { work_id: null, entity_work_id: null },
    ...overrides
  };
}

function promotedFixture(created = true): {
  status: 'promoted';
  novel_id: string;
  character_index: number;
  character_id: string;
  created: boolean;
  promoted_at: string;
  tags: string[];
  tag_refs: [];
  tag_scope: { work_id: null; entity_work_id: null };
} {
  return {
    status: 'promoted',
    novel_id: NOVEL_ID,
    character_index: 0,
    character_id: CHARACTER_ID,
    created,
    promoted_at: PROMOTED_AT,
    tags: [],
    tag_refs: [],
    tag_scope: { work_id: null, entity_work_id: null }
  };
}

const unlinkedRow: NovelCharacterRow = { index: 0, name: '林远', description: '青云城少年', relationships: [] };
const linkedRow: NovelCharacterRow = {
  index: 1,
  name: '苏清',
  description: '青云城少女',
  relationships: [],
  linkedCharacterId: CHARACTER_ID
};

async function fillRequiredFields(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.type(screen.getByLabelText('身份'), '青云城少年');
  await user.type(screen.getByLabelText('性格关键词'), '隐忍、护短、谨慎');
  fireEvent.change(screen.getByLabelText(/人物背景/), { target: { value: BACKGROUND } });
}

describe('NovelCharacterPromoteList · 入口可见性', () => {
  it('未建档角色显示提升入口，已建档角色只显示状态徽标', () => {
    const { client } = makeClient();
    render(
      <NovelCharacterPromoteList
        novelId={NOVEL_ID}
        characters={[unlinkedRow, linkedRow]}
        client={client}
        onPromoted={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: '提升为档案：林远' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '提升为档案：苏清' })).toBeNull();
    expect(screen.getByText('已建档')).toBeInTheDocument();
  });
});

describe('NovelCharacterPromoteList · 预览 → 确认 → 提交', () => {
  it('先预览（confirm=false），补全 P0 后提交流程并回调成功提示', async () => {
    const user = userEvent.setup();
    const { client, promote } = makeClient();
    promote.mockResolvedValueOnce(previewFixture()).mockResolvedValueOnce(promotedFixture(true));
    const onPromoted = vi.fn();
    render(
      <NovelCharacterPromoteList
        novelId={NOVEL_ID}
        characters={[unlinkedRow]}
        client={client}
        onPromoted={onPromoted}
      />
    );

    await user.click(screen.getByRole('button', { name: '提升为档案：林远' }));

    expect(await screen.findByRole('dialog', { name: '提升为角色档案：林远' })).toBeInTheDocument();
    expect(promote).toHaveBeenCalledWith(NOVEL_ID, { character_index: 0, confirm: false });
    // 预览展示将创建的字段、缺失项与来源
    expect(screen.getByText(/快照信息不足以直接建档/)).toBeInTheDocument();
    expect(screen.getByText(/青梅竹马/)).toBeInTheDocument();
    // 必填项未补全时主按钮禁用
    expect(screen.getByRole('button', { name: '创建档案' })).toBeDisabled();

    await fillRequiredFields(user);
    const confirm = screen.getByRole('button', { name: '创建档案' });
    expect(confirm).toBeEnabled();
    await user.click(confirm);

    await waitFor(() => {
      expect(onPromoted).toHaveBeenCalledWith('已创建角色档案《林远》');
    });
    expect(promote).toHaveBeenLastCalledWith(NOVEL_ID, {
      character_index: 0,
      mode: 'create',
      overrides: { identity: '青云城少年', personality: ['隐忍', '护短', '谨慎'], background: BACKGROUND },
      confirm: true
    });
    // 成功后关闭面板
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('幂等回放：created=false 提示已建档且未重复创建', async () => {
    const user = userEvent.setup();
    const { client, promote } = makeClient();
    promote.mockResolvedValueOnce(previewFixture()).mockResolvedValueOnce(promotedFixture(false));
    const onPromoted = vi.fn();
    render(
      <NovelCharacterPromoteList
        novelId={NOVEL_ID}
        characters={[unlinkedRow]}
        client={client}
        onPromoted={onPromoted}
      />
    );

    await user.click(screen.getByRole('button', { name: '提升为档案：林远' }));
    await screen.findByRole('dialog');
    await fillRequiredFields(user);
    await user.click(screen.getByRole('button', { name: '创建档案' }));

    await waitFor(() => {
      expect(onPromoted).toHaveBeenCalledWith('该角色已建档（林远），本次未重复创建');
    });
  });

  it('提交失败展示服务端文案并保留面板可重试', async () => {
    const user = userEvent.setup();
    const { client, promote } = makeClient();
    promote
      .mockResolvedValueOnce(previewFixture())
      .mockRejectedValueOnce(
        new ApiError(422, 'PROMOTION_FIELDS_INCOMPLETE', '提升前需补全角色档案必填字段', { missing_fields: ['background'] }, 'req-1')
      );
    const onPromoted = vi.fn();
    render(
      <NovelCharacterPromoteList
        novelId={NOVEL_ID}
        characters={[unlinkedRow]}
        client={client}
        onPromoted={onPromoted}
      />
    );

    await user.click(screen.getByRole('button', { name: '提升为档案：林远' }));
    await screen.findByRole('dialog');
    await fillRequiredFields(user);
    await user.click(screen.getByRole('button', { name: '创建档案' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('提升前需补全角色档案必填字段');
    expect(onPromoted).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '创建档案' })).toBeEnabled();
  });

  it('预览失败展示错误并可重试', async () => {
    const user = userEvent.setup();
    const { client, promote } = makeClient();
    promote
      .mockRejectedValueOnce(new ApiError(404, 'NOT_FOUND', '角色快照不存在', undefined, 'req-2'))
      .mockResolvedValueOnce(previewFixture());
    render(
      <NovelCharacterPromoteList
        novelId={NOVEL_ID}
        characters={[unlinkedRow]}
        client={client}
        onPromoted={vi.fn()}
      />
    );

    await user.click(screen.getByRole('button', { name: '提升为档案：林远' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('角色快照不存在');
    await user.click(screen.getByRole('button', { name: '重试预览' }));
    expect(await screen.findByLabelText('身份')).toBeInTheDocument();
  });
});

describe('NovelCharacterPromoteList · 冲突候选', () => {
  it('重名候选可关联已有档案，提交带 existing_character_id', async () => {
    const user = userEvent.setup();
    const { client, promote } = makeClient();
    promote
      .mockResolvedValueOnce(
        previewFixture({
          candidates: [{ character_id: CHARACTER_ID, title: '林远档案', name: '林远', matched_on: 'name' }]
        })
      )
      .mockResolvedValueOnce(promotedFixture(false));
    const onPromoted = vi.fn();
    render(
      <NovelCharacterPromoteList
        novelId={NOVEL_ID}
        characters={[unlinkedRow]}
        client={client}
        onPromoted={onPromoted}
      />
    );

    await user.click(screen.getByRole('button', { name: '提升为档案：林远' }));
    await screen.findByRole('dialog');
    expect(screen.getByText(/姓名命中/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '关联此档案：林远' }));
    await user.click(screen.getByRole('button', { name: '关联档案' }));

    await waitFor(() => {
      expect(promote).toHaveBeenLastCalledWith(
        NOVEL_ID,
        expect.objectContaining({ mode: 'link_existing', existing_character_id: CHARACTER_ID, confirm: true })
      );
    });
    expect(onPromoted).toHaveBeenCalledWith('该角色已建档（林远），本次未重复创建');
  });

  it('预览显示 current_link 时提示已建档且禁用提交', async () => {
    const user = userEvent.setup();
    const { client, promote } = makeClient();
    promote.mockResolvedValueOnce(
      previewFixture({ current_link: { character_id: CHARACTER_ID, promoted_at: PROMOTED_AT } })
    );
    render(
      <NovelCharacterPromoteList
        novelId={NOVEL_ID}
        characters={[unlinkedRow]}
        client={client}
        onPromoted={vi.fn()}
      />
    );

    await user.click(screen.getByRole('button', { name: '提升为档案：林远' }));
    expect(await screen.findByText('该角色已建档，无需重复提升。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '创建档案' })).toBeDisabled();
  });
});

describe('novel character promote · 纯函数', () => {
  it('splitPersonality 支持顿号/逗号/分号/换行并去空去重', () => {
    expect(splitPersonality(' 隐忍、护短，谨慎; 隐忍\n')).toEqual(['隐忍', '护短', '谨慎']);
  });

  it('promotionIssues 与后端 missing_fields 同口径', () => {
    expect(promotionIssues({ identity: '', personality: '', background: '' })).toEqual([
      '身份不能为空',
      '性格关键词至少 3 条（顿号或逗号分隔）',
      '人物背景需 100–400 字（当前 0 字）'
    ]);
    expect(promotionIssues({ identity: '青云城少年', personality: '隐忍、护短、谨慎', background: BACKGROUND })).toEqual([]);
  });

  it('toNovelCharacterRows 防御式归一快照 JSON', () => {
    const rows = toNovelCharacterRows([
      null,
      { name: '林远', description: '青云城少年', relationships: ['苏清：青梅竹马', 1] },
      { name: '苏清', description: '青云城少女', linked_character_id: CHARACTER_ID, promoted_at: PROMOTED_AT },
      'bad'
    ]);
    expect(rows).toHaveLength(2);
    // 下标保留原始位置，脏数据被跳过也不会让预览/提交定位漂移
    expect(rows[0]).toMatchObject({ index: 1, name: '林远', relationships: ['苏清：青梅竹马'] });
    expect(rows[1]).toMatchObject({
      index: 2,
      name: '苏清',
      linkedCharacterId: CHARACTER_ID,
      promotedAt: PROMOTED_AT
    });
  });
});

describe('StructuredTemplate · 小说角色块接入', () => {
  const novelStructured = {
    characters: [{ name: '林远', description: '青云城少年', relationships: [] }],
    plot_lines: [],
    narrative_style: [],
    world_setting: '九州'
  } as unknown as KnowledgeEntryDetail['structured'];

  it('传入 novelPromote 时角色块渲染提升入口', () => {
    render(
      <StructuredTemplate
        entryType="novel"
        structured={novelStructured}
        novelPromote={{ novelId: NOVEL_ID, onPromoted: vi.fn() }}
      />
    );
    expect(screen.getByRole('button', { name: '提升为档案：林远' })).toBeInTheDocument();
  });

  it('缺签名走降级渲染时仍保留角色提升入口', () => {
    render(
      <StructuredTemplate
        entryType="novel"
        structured={{ ...novelStructured, world_setting: '' } as unknown as KnowledgeEntryDetail['structured']}
        novelPromote={{ novelId: NOVEL_ID, onPromoted: vi.fn() }}
      />
    );
    expect(screen.getByRole('button', { name: '提升为档案：林远' })).toBeInTheDocument();
    expect(screen.getByText('结构化内容（旧版结构，仅降级展示）')).toBeInTheDocument();
  });
});
