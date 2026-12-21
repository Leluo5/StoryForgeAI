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

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { KnowledgeEntryDetail, PromoteNovelCharacterPreview } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import type { KnowledgeClient } from './knowledge-client';
import {
  isEntityTagName,
  normalizeTagName,
  NovelCharacterPromoteList,
  promotionIssues,
  promotionTagsFromPreview,
  splitPersonality,
  tagScopeLabel,
  tagWorkId,
  toNovelCharacterRows,
  type NovelCharacterRow
} from './novel-character-promote';
import { StructuredTemplate } from './structured-template';

const NOVEL_ID = '11111111-1111-4111-8111-111111111111';
const CHARACTER_ID = '22222222-2222-4222-8222-222222222222';
const WORK_ID = '33333333-3333-4333-8333-333333333333';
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

/** D-4 标签携带：预览回传的并集标签 + 解析后的写入域（作品域） */
function previewWithTags(overrides: Partial<PromoteNovelCharacterPreview> = {}): PromoteNovelCharacterPreview {
  return previewFixture({
    tags: ['玄幻', '权谋', '林远'],
    tag_refs: [
      { slug: 'xuanhuan', name: '玄幻', scope: 'work', work_id: WORK_ID },
      { slug: 'quanmou', name: '权谋', scope: 'work', work_id: WORK_ID },
      { slug: 'linyuan', name: '林远', scope: 'work', work_id: WORK_ID }
    ],
    tag_scope: { work_id: WORK_ID, entity_work_id: WORK_ID },
    ...overrides
  });
}

function promoteTagFixture(count: number): { tags: string[]; tag_refs: PromoteNovelCharacterPreview['tag_refs'] } {
  const tags = Array.from({ length: count }, (_, index) => `题材${index + 1}`);
  return {
    tags,
    tag_refs: tags.map((name, index) => ({
      slug: `tag-${index + 1}`,
      name,
      scope: 'work' as const,
      work_id: WORK_ID
    }))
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
      tags: [],
      tag_scope: { work_id: null, entity_work_id: null },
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

describe('NovelCharacterPromoteList · 标签携带（D-4）', () => {
  /** 打开面板：预览返回带标签的并集，提交成功用幂等 fixture 兜底 */
  async function openDialog(
    preview: PromoteNovelCharacterPreview = previewWithTags()
  ): Promise<{ user: ReturnType<typeof userEvent.setup>; promote: PromoteMock }> {
    const user = userEvent.setup();
    const { client, promote } = makeClient();
    promote.mockResolvedValueOnce(preview).mockResolvedValueOnce(promotedFixture(true));
    render(
      <NovelCharacterPromoteList
        novelId={NOVEL_ID}
        characters={[unlinkedRow]}
        client={client}
        onPromoted={vi.fn()}
      />
    );
    await user.click(screen.getByRole('button', { name: '提升为档案：林远' }));
    await screen.findByRole('dialog');
    return { user, promote };
  }

  it('预览按来源分组展示标签，并按 tag_scope 标注作品域 / 全局', async () => {
    await openDialog();

    expect(screen.getByText('将携带的标签（3/20）')).toBeInTheDocument();
    expect(screen.getByText('角色名实体（entity）')).toBeInTheDocument();
    expect(screen.getByText('小说继承（theme / element）')).toBeInTheDocument();

    const entityGroup = screen.getByRole('list', { name: '角色名实体（entity）标签' });
    expect(within(entityGroup).getByText('林远')).toBeInTheDocument();
    expect(within(entityGroup).getByText(`作品域（${WORK_ID.slice(0, 8)}）`)).toBeInTheDocument();

    // 小说继承的 theme / element 标签随 tag_scope 落在作品域
    const inheritedGroup = screen.getByRole('list', { name: '小说继承（theme / element）标签' });
    expect(within(inheritedGroup).getByText('玄幻')).toBeInTheDocument();
    expect(within(inheritedGroup).getByText('权谋')).toBeInTheDocument();
    expect(within(inheritedGroup).getAllByText(`作品域（${WORK_ID.slice(0, 8)}）`)).toHaveLength(2);
  });

  it('全局库小说：标签写入作者域，角色名不自动建实体', async () => {
    await openDialog(
      previewFixture({
        tags: ['权谋', '救赎'],
        tag_refs: [
          { slug: 'quanmou', name: '权谋', scope: 'author', work_id: null },
          { slug: 'jiushu', name: '救赎', scope: 'author', work_id: null }
        ]
      })
    );

    expect(screen.getByText(/来源小说在全局库/)).toBeInTheDocument();
    expect(screen.queryByLabelText('普通标签写入域')).toBeNull();
    const inheritedGroup = screen.getByRole('list', { name: '小说继承（theme / element）标签' });
    expect(within(inheritedGroup).getAllByText('全局（作者域）')).toHaveLength(2);
  });

  it('删除标签后提交不再携带该标签', async () => {
    const { user, promote } = await openDialog();

    await user.click(screen.getByRole('button', { name: '删除标签：玄幻' }));
    expect(screen.queryByText('玄幻')).toBeNull();
    expect(screen.getByText('将携带的标签（2/20）')).toBeInTheDocument();

    await fillRequiredFields(user);
    await user.click(screen.getByRole('button', { name: '创建档案' }));

    await waitFor(() => {
      expect(promote).toHaveBeenLastCalledWith(
        NOVEL_ID,
        expect.objectContaining({
          tags: ['权谋', '林远'],
          tag_scope: { work_id: WORK_ID, entity_work_id: WORK_ID }
        })
      );
    });
  });

  it('手动新增标签（展示名或 slug）计入提交并归入手动新增分组', async () => {
    const { user, promote } = await openDialog();

    await user.type(screen.getByLabelText('新增标签'), '救赎');
    await user.click(screen.getByRole('button', { name: '添加标签' }));
    await user.type(screen.getByLabelText('新增标签'), 'jiushu');
    await user.click(screen.getByRole('button', { name: '添加标签' }));

    expect(screen.getByText('手动新增')).toBeInTheDocument();
    expect(screen.getByText('救赎')).toBeInTheDocument();
    expect(screen.getByText('jiushu')).toBeInTheDocument();
    expect(screen.getByText('将携带的标签（5/20）')).toBeInTheDocument();

    await fillRequiredFields(user);
    await user.click(screen.getByRole('button', { name: '创建档案' }));

    await waitFor(() => {
      expect(promote).toHaveBeenLastCalledWith(
        NOVEL_ID,
        expect.objectContaining({ tags: ['玄幻', '权谋', '林远', '救赎', 'jiushu'] })
      );
    });
  });

  it('重复新增同名标签给出可读提示，不重复写入', async () => {
    const { user } = await openDialog();

    await user.type(screen.getByLabelText('新增标签'), '玄幻');
    await user.click(screen.getByRole('button', { name: '添加标签' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('标签「玄幻」已在列表中。');
    expect(screen.getByText('将携带的标签（3/20）')).toBeInTheDocument();
  });

  it('达到 20 个上限后禁用新增并提示上限', async () => {
    const fixture = promoteTagFixture(20);
    await openDialog(
      previewFixture({
        ...fixture,
        tag_scope: { work_id: WORK_ID, entity_work_id: WORK_ID }
      })
    );

    expect(screen.getByText('将携带的标签（20/20）')).toBeInTheDocument();
    expect(screen.getByText(/最多 20 个标签，已达上限/)).toBeInTheDocument();
    expect(screen.getByLabelText('新增标签')).toBeDisabled();
    expect(screen.getByRole('button', { name: '添加标签' })).toBeDisabled();
  });

  it('服务端并集超过 20 个时给出可读错误并禁用提交', async () => {
    const fixture = promoteTagFixture(21);
    const { user } = await openDialog(
      previewFixture({
        ...fixture,
        tag_scope: { work_id: WORK_ID, entity_work_id: WORK_ID }
      })
    );

    expect(screen.getByText(/当前 21 个标签超过上限 20，请删除后再提交/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '创建档案' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: '删除标签：题材1' }));
    expect(screen.queryByText(/超过上限 20，请删除后再提交/)).toBeNull();
    expect(screen.getByText('将携带的标签（20/20）')).toBeInTheDocument();
  });

  it('create / link_existing / merge 三种方式提交都带编辑后的 tags 与 tag_scope', async () => {
    const user = userEvent.setup();
    const { client, promote } = makeClient();
    const draftPreview = previewWithTags({
      candidates: [{ character_id: CHARACTER_ID, title: '林远档案', name: '林远', matched_on: 'name' }]
    });
    promote
      .mockResolvedValueOnce(draftPreview)
      .mockResolvedValueOnce(promotedFixture(true))
      .mockResolvedValueOnce(draftPreview)
      .mockResolvedValueOnce(promotedFixture(false))
      .mockResolvedValueOnce(draftPreview)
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

    const expectedTagPayload = {
      tags: ['玄幻', '权谋', '林远'],
      tag_scope: { work_id: WORK_ID, entity_work_id: WORK_ID }
    };

    // create
    await user.click(screen.getByRole('button', { name: '提升为档案：林远' }));
    await screen.findByRole('dialog');
    await fillRequiredFields(user);
    await user.click(screen.getByRole('button', { name: '创建档案' }));
    await waitFor(() => {
      expect(promote).toHaveBeenLastCalledWith(
        NOVEL_ID,
        expect.objectContaining({ mode: 'create', ...expectedTagPayload })
      );
    });

    // link_existing
    await user.click(screen.getByRole('button', { name: '提升为档案：林远' }));
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: '关联此档案：林远' }));
    await user.click(screen.getByRole('button', { name: '关联档案' }));
    await waitFor(() => {
      expect(promote).toHaveBeenLastCalledWith(
        NOVEL_ID,
        expect.objectContaining({
          mode: 'link_existing',
          existing_character_id: CHARACTER_ID,
          ...expectedTagPayload
        })
      );
    });

    // merge
    await user.click(screen.getByRole('button', { name: '提升为档案：林远' }));
    await screen.findByRole('dialog');
    await user.click(screen.getByRole('button', { name: '合并到此档案：林远' }));
    await user.click(screen.getByRole('button', { name: '合并补全' }));
    await waitFor(() => {
      expect(promote).toHaveBeenLastCalledWith(
        NOVEL_ID,
        expect.objectContaining({
          mode: 'merge',
          existing_character_id: CHARACTER_ID,
          ...expectedTagPayload
        })
      );
    });
  });

  it('调整 tag_scope 后按契约字段提交新写入域，标签域徽标同步更新', async () => {
    const { user, promote } = await openDialog();

    await user.selectOptions(screen.getByLabelText('普通标签写入域'), '');

    // 普通标签改为作者域，角色名实体沿用预览值
    const inheritedGroup = screen.getByRole('list', { name: '小说继承（theme / element）标签' });
    expect(within(inheritedGroup).getAllByText('全局（作者域）')).toHaveLength(2);
    const entityGroup = screen.getByRole('list', { name: '角色名实体（entity）标签' });
    expect(within(entityGroup).getByText(`作品域（${WORK_ID.slice(0, 8)}）`)).toBeInTheDocument();

    await fillRequiredFields(user);
    await user.click(screen.getByRole('button', { name: '创建档案' }));

    await waitFor(() => {
      expect(promote).toHaveBeenLastCalledWith(
        NOVEL_ID,
        expect.objectContaining({ tag_scope: { work_id: null, entity_work_id: WORK_ID } })
      );
    });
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

  it('标签来源与写入域判定与服务端口径一致', () => {
    expect(normalizeTagName('  林远 ')).toBe('林远');
    expect(isEntityTagName('林远', '林远')).toBe(true);
    expect(isEntityTagName('苏清', '林远')).toBe(false);
    expect(tagScopeLabel(WORK_ID)).toBe(`作品域（${WORK_ID.slice(0, 8)}）`);
    expect(tagScopeLabel(null)).toBe('全局（作者域）');
    // 预览 tag_refs 顺序即服务端「将写入」顺序，角色名同名归 entity
    expect(promotionTagsFromPreview(previewWithTags())).toEqual([
      { name: '玄幻', source: 'inherited' },
      { name: '权谋', source: 'inherited' },
      { name: '林远', source: 'entity' }
    ]);
    expect(tagWorkId('林远', '林远', { work_id: null, entity_work_id: WORK_ID })).toBe(WORK_ID);
    expect(tagWorkId('玄幻', '林远', { work_id: null, entity_work_id: WORK_ID })).toBeNull();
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
