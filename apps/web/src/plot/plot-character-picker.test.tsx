import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { DerivationCharacterRef } from '@storyforge/contracts';
import type { PlotRosterSuggestion } from './plot-client';
import { PlotCharacterPicker, type CharacterSearchSource } from './plot-character-picker';

const workId = '11111111-1111-4111-8111-111111111111';
const nodeId = '22222222-2222-4222-8222-222222222222';

function suggestion(overrides: Partial<PlotRosterSuggestion> & Pick<PlotRosterSuggestion, 'character_id' | 'name'>): PlotRosterSuggestion {
  return {
    one_line: '',
    status: 'active',
    relation_label: null,
    is_exclusive: false,
    source: 'roster',
    ...overrides
  };
}

function ref(id: string, name: string): DerivationCharacterRef {
  return { character_id: id, name, source: 'roster' };
}

type PickerClient = { suggestDerivationCharacters: ReturnType<typeof vi.fn> };

function makeClient(characters: PlotRosterSuggestion[] = []): PickerClient {
  return { suggestDerivationCharacters: vi.fn(async () => ({ characters })) };
}

function Harness(props: {
  client: PickerClient;
  initial?: DerivationCharacterRef[];
  searchCharacters?: CharacterSearchSource;
}) {
  const [refs, setRefs] = useState<DerivationCharacterRef[]>(props.initial ?? []);
  return (
    <PlotCharacterPicker
      workId={workId}
      nodeId={nodeId}
      value={refs}
      onChange={setRefs}
      client={props.client}
      {...(props.searchCharacters ? { searchCharacters: props.searchCharacters } : {})}
    />
  );
}

describe('PlotCharacterPicker', () => {
  it('自动带入建议角色并展示关系、专属与来源', async () => {
    const client = makeClient([
      suggestion({ character_id: 'c1', name: '林远', is_exclusive: true }),
      suggestion({ character_id: 'c2', name: '沈秋', relation_label: '师徒' })
    ]);
    render(<Harness client={client} />);

    expect(await screen.findByText('已带入 2 人，上限 6')).toBeVisible();
    expect(screen.getByText('林远')).toBeVisible();
    expect(screen.getByText('沈秋')).toBeVisible();
    expect(screen.getByText('归属角色')).toBeVisible();
    expect(screen.getByText('师徒')).toBeVisible();
    expect(screen.getByText('专属')).toBeVisible();
    expect(screen.getAllByText('来源：角色版图')).toHaveLength(2);
    expect(client.suggestDerivationCharacters).toHaveBeenCalledWith(workId, nodeId, 6);
  });

  it('可逐个移除已带入角色', async () => {
    const client = makeClient();
    render(<Harness client={client} initial={[ref('c1', '林远'), ref('c2', '沈秋')]} />);

    expect(await screen.findByText('已带入 2 人，上限 6')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: '移除 林远' }));

    expect(screen.queryByText('林远')).toBeNull();
    expect(screen.getByText('沈秋')).toBeVisible();
    expect(screen.getByText('已带入 1 人，上限 6')).toBeVisible();
  });

  it('搜索添加角色并标注归档；已添加项不重复追加', async () => {
    const searchCharacters = vi.fn(async () => [
      { id: 'c9', name: '阿九', status: 'active' as const },
      { id: 'c10', name: '旧友', status: 'archived' as const }
    ]);
    const client = makeClient();
    render(<Harness client={client} searchCharacters={searchCharacters} />);

    await userEvent.type(screen.getByLabelText('搜索角色'), '阿');
    await userEvent.click(screen.getByRole('button', { name: '搜索' }));
    await waitFor(() => expect(searchCharacters).toHaveBeenCalledWith(workId, '阿'));

    const archivedRow = (await screen.findByText('旧友')).closest('li')!;
    expect(within(archivedRow).getByText('归档')).toBeVisible();

    const activeRow = screen.getByText('阿九').closest('li')!;
    await userEvent.click(within(activeRow).getByRole('button', { name: '添加' }));

    expect(screen.getByText('已带入 1 人，上限 6')).toBeVisible();
    expect(within(activeRow).getByRole('button', { name: '已添加' })).toBeDisabled();
  });

  it('达到 6 人上限时禁用添加并说明', async () => {
    const six = Array.from({ length: 6 }, (_, index) => ref(`c${index}`, `角色${index}`));
    const searchCharacters = vi.fn(async () => [{ id: 'extra', name: '后来者', status: 'active' as const }]);
    const client = makeClient();
    render(<Harness client={client} initial={six} searchCharacters={searchCharacters} />);

    expect(screen.getByText('已带入 6 人，上限 6')).toBeVisible();
    expect(screen.getByText('已达 6 人上限，移除后再添加。')).toBeVisible();

    await userEvent.type(screen.getByLabelText('搜索角色'), '后');
    await userEvent.click(screen.getByRole('button', { name: '搜索' }));
    const row = (await screen.findByText('后来者')).closest('li')!;
    expect(within(row).getByRole('button', { name: '已达上限' })).toBeDisabled();
  });

  it('建议角色加载失败时给出可读错误', async () => {
    const client = {
      suggestDerivationCharacters: vi.fn(async () => {
        throw new Error('读取建议角色失败');
      })
    };
    render(<Harness client={client} />);

    expect(await screen.findByRole('alert')).toHaveTextContent('读取建议角色失败');
  });
});
