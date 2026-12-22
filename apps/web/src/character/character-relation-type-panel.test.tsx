import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { CharacterRelationType } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import type { CharacterClient } from './character-client';
import { CharacterRelationTypePanel } from './character-relation-type-panel';

const WORK_ID = '11111111-1111-4111-8111-111111111111';
const BUILTIN_ENABLED = '22222222-2222-4222-8222-222222222222';
const BUILTIN_DISABLED = '33333333-3333-4333-8333-333333333333';
const CUSTOM_ENABLED = '44444444-4444-4444-8444-444444444444';

function makeType(overrides: Partial<CharacterRelationType>): CharacterRelationType {
  return {
    id: BUILTIN_ENABLED,
    work_id: WORK_ID,
    code: 'master_apprentice',
    label: '师徒',
    group_key: 'social',
    group_label: '社会',
    directed: true,
    reverse_label: '弟子',
    is_builtin: true,
    is_disabled: false,
    sort_order: 1,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides
  };
}

const types = [
  makeType({ id: BUILTIN_ENABLED, label: '师徒', sort_order: 1 }),
  makeType({ id: BUILTIN_DISABLED, code: 'camp_nemesis', label: '宿敌', sort_order: 2, is_disabled: true }),
  makeType({ id: CUSTOM_ENABLED, code: 'custom_ally', label: '盟友', is_builtin: false, sort_order: 3 })
];

function makeClient(overrides: Partial<Record<keyof CharacterClient, unknown>> = {}): CharacterClient {
  const base = {
    listRelationTypes: vi.fn(async () => types.map((type) => ({ ...type }))),
    updateRelationType: vi.fn(async (_workId: string, typeId: string, patch: { is_disabled?: boolean }) => {
      const current = types.find((type) => type.id === typeId)!;
      return { ...current, is_disabled: patch.is_disabled ?? current.is_disabled };
    }),
    deleteRelationType: vi.fn(async () => ({ deleted: true as const }))
  };
  return { ...base, ...overrides } as unknown as CharacterClient;
}

function renderPanel(client: CharacterClient, onChanged = vi.fn()) {
  render(
    <CharacterRelationTypePanel workId={WORK_ID} open client={client} onClose={() => {}} onChanged={onChanged} />
  );
  return onChanged;
}

function rowOf(label: string): HTMLElement {
  const row = screen.getByText(label).closest('li');
  if (!row) throw new Error(`未找到关系类型行：${label}`);
  return row;
}

describe('CharacterRelationTypePanel · 批次 3 T3.5', () => {
  it('列出内置与自定义类型，并标识停用状态', async () => {
    const client = makeClient();
    renderPanel(client);

    await waitFor(() => expect(client.listRelationTypes).toHaveBeenCalledWith(WORK_ID));
    expect(await screen.findByText('师徒')).toBeVisible();

    const enabledRow = rowOf('师徒');
    expect(enabledRow).toHaveAttribute('data-disabled', 'false');
    expect(within(enabledRow).getByText('启用中')).toBeVisible();
    expect(within(enabledRow).getByText('内置')).toBeVisible();

    const disabledRow = rowOf('宿敌');
    expect(disabledRow).toHaveAttribute('data-disabled', 'true');
    expect(within(disabledRow).getByText('已停用')).toBeVisible();

    const customRow = rowOf('盟友');
    expect(within(customRow).getByText('自定义')).toBeVisible();
    expect(within(customRow).getByText('启用中')).toBeVisible();

    expect(screen.getByRole('status')).toHaveTextContent('共 3 个类型 · 已停用 1 个');
  });

  it('停用后标识为已停用，恢复后回到启用中', async () => {
    const client = makeClient();
    const updateRelationType = client.updateRelationType as ReturnType<typeof vi.fn>;
    const onChanged = renderPanel(client);

    await screen.findByText('师徒');
    await userEvent.click(screen.getByRole('button', { name: '停用 师徒' }));

    expect(updateRelationType).toHaveBeenCalledWith(WORK_ID, BUILTIN_ENABLED, { is_disabled: true });
    await waitFor(() => expect(rowOf('师徒')).toHaveAttribute('data-disabled', 'true'));
    expect(within(rowOf('师徒')).getByText('已停用')).toBeVisible();
    expect(await screen.findByText('已停用关系类型：师徒')).toBeVisible();
    expect(onChanged).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', { name: '恢复 师徒' }));

    expect(updateRelationType).toHaveBeenLastCalledWith(WORK_ID, BUILTIN_ENABLED, { is_disabled: false });
    await waitFor(() => expect(rowOf('师徒')).toHaveAttribute('data-disabled', 'false'));
    expect(within(rowOf('师徒')).getByText('启用中')).toBeVisible();
    expect(await screen.findByText('已恢复关系类型：师徒')).toBeVisible();
  });

  it('内置类型不可删除（可停用），自定义类型可删除', async () => {
    const client = makeClient();
    renderPanel(client);

    await screen.findByText('师徒');
    const builtinDelete = screen.getByRole('button', { name: '删除 师徒' });
    expect(builtinDelete).toBeDisabled();
    expect(builtinDelete).toHaveAttribute('title', '内置类型不可删除，可改为停用');
    expect(screen.getByRole('button', { name: '停用 师徒' })).toBeEnabled();

    await userEvent.click(screen.getByRole('button', { name: '删除 盟友' }));

    expect(client.deleteRelationType).toHaveBeenCalledWith(WORK_ID, CUSTOM_ENABLED);
    await waitFor(() => expect(screen.queryByText('盟友')).toBeNull());
    expect(await screen.findByText('已删除关系类型：盟友')).toBeVisible();
  });

  it('自定义类型被关系引用时按后端 409 口径提示', async () => {
    const deleteRelationType = vi.fn(async () => {
      throw new ApiError(409, 'CONFLICT', '类型已被引用，禁止删除', { code: 'RELATION_TYPE_HAS_INSTANCES' }, 'req-1');
    });
    const client = makeClient({ deleteRelationType });
    renderPanel(client);

    await screen.findByText('盟友');
    await userEvent.click(screen.getByRole('button', { name: '删除 盟友' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('该关系类型已被关系引用，无法删除');
    // 删除失败时保留该行，避免误以为已删除
    expect(screen.getByText('盟友')).toBeVisible();
  });
});
