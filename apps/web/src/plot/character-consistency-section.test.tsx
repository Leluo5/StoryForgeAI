import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Character } from '@storyforge/contracts';
import { parseDocument } from '@storyforge/editor-schema';
import { CharacterConsistencySection } from './character-consistency-section';
import {
  publishChapterEditor,
  registerChapterEditorActions,
  resetChapterEditorForTest
} from '../workbench/chapter-editor-bridge';
import { resetCharacterIgnoresForTest } from './character-consistency-ignore';

const WORK_ID = 'work-1';
const CHAPTER_ID = 'chapter-1';

function character(id: string, name: string, aliases: string[], status: Character['status'] = 'active'): Character {
  return {
    id, work_id: WORK_ID, name, aliases, identity: null, age: null, gender: null,
    personality: '', experience: '', country_region: null, faith: null, faction: null,
    race: null, occupation: null, age_band: null, attributes: {}, avatar_asset_id: null,
    status, merged_into_id: null, archived_at: null, origin: 'manual', version: 1,
    created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z'
  } as Character;
}

function publishDoc(texts: string[]): void {
  publishChapterEditor({
    chapterId: CHAPTER_ID,
    document: parseDocument({
      type: 'doc',
      content: texts.map((text, index) => ({
        type: 'paragraph',
        attrs: { pid: `${String(index + 1).padStart(8, '0')}-1111-4111-8111-111111111111` },
        content: [{ type: 'text', text }]
      }))
    }).toJSON(),
    cursorPos: 1,
    readOnly: false
  });
}

let openFind: ReturnType<typeof vi.fn>;
let jumpToParagraphOffset: ReturnType<typeof vi.fn>;

beforeEach(() => {
  resetChapterEditorForTest();
  resetCharacterIgnoresForTest(WORK_ID);
  openFind = vi.fn();
  jumpToParagraphOffset = vi.fn();
  registerChapterEditorActions({ jumpToBlock: vi.fn(), jumpToParagraphOffset, focus: vi.fn(), openFind });
  publishDoc(['林墨走进客栈。墨哥笑了。林墨回头。苏晚最后出现。']);
});

afterEach(() => {
  resetChapterEditorForTest();
  resetCharacterIgnoresForTest(WORK_ID);
  localStorage.clear();
});

const characters = [
  character('c1', '林墨', ['墨哥']),
  character('c2', '苏晚', [], 'archived')
];

function renderSection(overrides: Partial<Parameters<typeof CharacterConsistencySection>[0]> = {}) {
  const client = {
    listCharacters: vi.fn().mockResolvedValue({ items: characters, next_cursor: null })
  };
  render(
    <CharacterConsistencySection
      workId={WORK_ID}
      chapterId={CHAPTER_ID}
      characterClient={client}
      onOpenCharacter={vi.fn()}
      onOpenChapter={vi.fn()}
      {...overrides}
    />
  );
  return client;
}

describe('CharacterConsistencySection (W2 5c)', () => {
  it('runs chapter rules, shows P1 first, and jumps to the exact paragraph offset', async () => {
    const client = renderSection();
    await waitFor(() => expect(screen.getByText('角色库：2 个')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '检查本章' }));
    await waitFor(() => expect(screen.getByText(/检查完成：2 条问题/)).toBeInTheDocument());

    const items = screen.getAllByRole('listitem').filter((item) => item.getAttribute('data-severity'));
    expect(items[0]?.getAttribute('data-severity')).toBe('P1');

    const jumpButtons = screen.getAllByRole('button', { name: '跳转' });
    fireEvent.click(jumpButtons[0]!);
    expect(jumpToParagraphOffset).toHaveBeenCalledWith(expect.any(String), expect.any(Number), expect.any(Number));
  });

  it('prefills find/replace instead of writing the document', async () => {
    const client = renderSection();
    await waitFor(() => expect(client.listCharacters).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText('角色库：2 个')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '检查本章' }));
    await waitFor(() => screen.getByRole('button', { name: '统一为规范名' }));
    fireEvent.click(screen.getByRole('button', { name: '统一为规范名' }));
    expect(openFind).toHaveBeenCalledWith('墨哥', '林墨');
  });

  it('blocks ignore without a reason and counts it after a reason is provided', async () => {
    const client = renderSection();
    await waitFor(() => expect(client.listCharacters).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText('角色库：2 个')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '检查本章' }));
    await waitFor(() => screen.getAllByRole('button', { name: '忽略' }));

    fireEvent.click(screen.getAllByRole('button', { name: '忽略' })[0]!);
    expect(screen.getByRole('alert')).toHaveTextContent('忽略前请填写原因');

    const reasonInput = screen.getAllByLabelText(/忽略原因/)[0]!;
    fireEvent.change(reasonInput, { target: { value: '作者确认' } });
    fireEvent.click(screen.getAllByRole('button', { name: '忽略' })[0]!);
    await waitFor(() => expect(screen.getByText('本地忽略统计')).toBeInTheDocument());
    expect(screen.getByText(/归档角色出场：1 次/)).toBeInTheDocument();
  });

  it('groups full-book results by chapter and opens the target chapter', async () => {
    const loadTree = vi.fn().mockResolvedValue({
      work: { id: WORK_ID, title: '作品' },
      volumes: [],
      chapters: [
        { id: 'chapter-1', title: '第一章 雨夜' },
        { id: 'chapter-2', title: '第二章 旧信' }
      ]
    });
    const loadChapter = vi.fn(async (_workId: string, id: string) => ({
      id,
      document: parseDocument({
        type: 'doc',
        content: [{ type: 'paragraph', attrs: { pid: '11111111-1111-4111-8111-111111111111' }, content: [{ type: 'text', text: '苏晚出现。' }] }]
      }).toJSON()
    }));
    const onOpenChapter = vi.fn();
    const client = renderSection({ loadTree: loadTree as never, loadChapter: loadChapter as never, onOpenChapter });
    await waitFor(() => expect(client.listCharacters).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText('角色库：2 个')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '全书' }));
    fireEvent.click(screen.getByRole('button', { name: '检查全书' }));
    await waitFor(() => expect(screen.getByText(/第一章 雨夜/)).toBeInTheDocument());
    expect(screen.getByText(/第二章 旧信/)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: '跳转' })[1]!);
    expect(onOpenChapter).toHaveBeenCalledWith('chapter-2');
  });
});
