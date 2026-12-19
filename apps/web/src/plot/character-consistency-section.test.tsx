import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Character, ConsistencyFinding, ConsistencyIgnore, ConsistencyRun } from '@storyforge/contracts';
import { parseDocument } from '@storyforge/editor-schema';
import { CharacterConsistencySection } from './character-consistency-section';
import type { ConsistencyClient } from './consistency-client';
import {
  publishChapterEditor,
  registerChapterEditorActions,
  resetChapterEditorForTest
} from '../workbench/chapter-editor-bridge';
import { resetCharacterIgnoresForTest } from './character-consistency-ignore';

const WORK_ID = 'work-1';
const CHAPTER_ID = 'chapter-1';
const PID1 = '00000001-1111-4111-8111-111111111111';
const FINGERPRINT = 'b'.repeat(64);

const DEFAULT_RULES: ConsistencyRun['rules'] = [
  'character_alias_mixed',
  'character_archived_appearance',
  'character_alias_ambiguous'
];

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

function runOf(overrides: Partial<ConsistencyRun> = {}): ConsistencyRun {
  return {
    id: 'run-1',
    work_id: WORK_ID,
    scope: 'chapter',
    rules: DEFAULT_RULES,
    rule_version: 'v2',
    status: 'succeeded',
    summary: { total: 1, by_rule: { character_alias_mixed: 1 }, duration_ms: 21 },
    created_by: 'a1',
    created_at: '2026-12-20T00:00:00.000Z',
    finished_at: '2026-12-20T00:00:00.000Z',
    ...overrides
  };
}

function serverFinding(overrides: Partial<ConsistencyFinding> = {}): ConsistencyFinding {
  return {
    id: 'finding-1',
    run_id: 'run-1',
    rule_code: 'character_alias_mixed',
    severity: 'P2',
    entity_type: 'character',
    entity_id: 'c1',
    chapter_id: CHAPTER_ID,
    paragraph_pid: PID1,
    offset: 7,
    length: 2,
    message: '「林墨」在本章同时使用规范名与别名「墨哥」（切换 2 次）',
    suggestion: '统一为规范名，或在确认无误后忽略',
    status: 'open',
    fingerprint: FINGERPRINT,
    ignore_count: 0,
    suppressed: false,
    created_at: '2026-12-20T00:00:00.000Z',
    jump: { tab: 'write', chapter_id: CHAPTER_ID, node_id: null },
    ...overrides
  };
}

function ignoreOf(overrides: Partial<ConsistencyIgnore> = {}): ConsistencyIgnore {
  return {
    work_id: WORK_ID,
    rule_code: 'character_alias_mixed',
    fingerprint: FINGERPRINT,
    reason: '作者确认',
    status: 'ignored',
    updated_by: 'a1',
    created_at: '2026-12-20T00:00:00.000Z',
    updated_at: '2026-12-20T00:00:00.000Z',
    ...overrides
  };
}

function makeConsistency(overrides: Partial<ConsistencyClient> = {}) {
  const check = overrides.check ?? vi.fn(async () => ({ run: runOf(), findings: [serverFinding()] }));
  const listIgnores = overrides.listIgnores ?? vi.fn(async () => ({ ignores: [] as ConsistencyIgnore[] }));
  const putIgnore = overrides.putIgnore ?? vi.fn(async () => ({ ignore: ignoreOf() }));
  const deleteIgnore = overrides.deleteIgnore ?? vi.fn(async () => ({ fingerprint: FINGERPRINT, removed: true }));
  const client = { check, listIgnores, putIgnore, deleteIgnore } as unknown as ConsistencyClient;
  return { client, check, listIgnores, putIgnore, deleteIgnore };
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

function renderSection(
  overrides: Partial<Parameters<typeof CharacterConsistencySection>[0]> = {},
  consistency = makeConsistency()
) {
  const characterClient = {
    listCharacters: vi.fn().mockResolvedValue({ items: characters, next_cursor: null })
  };
  render(
    <CharacterConsistencySection
      workId={WORK_ID}
      chapterId={CHAPTER_ID}
      characterClient={characterClient}
      consistencyClient={overrides.consistencyClient ?? consistency.client}
      onOpenCharacter={vi.fn()}
      onOpenChapter={vi.fn()}
      {...overrides}
    />
  );
  return { characterClient, consistency };
}

async function ready(): Promise<void> {
  await waitFor(() => expect(screen.getByText('角色库：2 个')).toBeInTheDocument());
}

describe('CharacterConsistencySection (W2 5c)', () => {
  it('reads server results, marks the source, and jumps with pid + offset + length', async () => {
    const { consistency } = renderSection();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: '检查本章' }));
    await waitFor(() => expect(screen.getByText(/检查完成：1 条问题/)).toBeInTheDocument());

    expect(consistency.check).toHaveBeenCalledWith(WORK_ID, {
      scope: 'chapter',
      chapter_id: CHAPTER_ID,
      rules: DEFAULT_RULES
    });
    expect(screen.getByText('服务端结果')).toBeInTheDocument();
    expect(screen.getByText(/结果来自服务端一致性中心/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '跳转' }));
    expect(jumpToParagraphOffset).toHaveBeenCalledWith(PID1, 7, 2);
  });

  it('prefills find/replace from the server finding by reading the paragraph text locally', async () => {
    const { consistency } = renderSection();
    await ready();
    fireEvent.click(screen.getByRole('button', { name: '检查本章' }));
    await waitFor(() => expect(consistency.check).toHaveBeenCalled());
    const prefill = await screen.findByRole('button', { name: '统一为规范名' });
    fireEvent.click(prefill);
    expect(openFind).toHaveBeenCalledWith('墨哥', '林墨');
  });

  it('ignores and un-ignores through the server endpoints and collapses ignored findings', async () => {
    const consistency = makeConsistency();
    renderSection({}, consistency);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: '检查本章' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '忽略' })).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '忽略' }));
    expect(screen.getByRole('alert')).toHaveTextContent('忽略前请填写原因');

    fireEvent.change(screen.getByLabelText(/忽略原因/), { target: { value: '作者确认' } });
    fireEvent.click(screen.getByRole('button', { name: '忽略' }));
    await waitFor(() => expect(consistency.putIgnore).toHaveBeenCalledWith(WORK_ID, {
      rule_code: 'character_alias_mixed',
      fingerprint: FINGERPRINT,
      reason: '作者确认'
    }));
    expect(await screen.findByText('已忽略 1 条')).toBeInTheDocument();
    expect(screen.getByText('忽略原因：作者确认')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '解除忽略' }));
    await waitFor(() => expect(consistency.deleteIgnore).toHaveBeenCalledWith(WORK_ID, FINGERPRINT));
    await waitFor(() => expect(screen.queryByText('已忽略 1 条')).toBeNull());
    expect(screen.getByRole('button', { name: '跳转' })).toBeInTheDocument();
  });

  it('collapses findings suppressed by a previous run and can un-ignore them', async () => {
    const consistency = makeConsistency({
      check: vi.fn(async () => ({ run: runOf(), findings: [serverFinding({ suppressed: true })] })),
      listIgnores: vi.fn(async () => ({ ignores: [ignoreOf({ reason: '上一轮已忽略' })] }))
    });
    renderSection({}, consistency);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: '检查本章' }));

    expect(await screen.findByText('已忽略 1 条')).toBeInTheDocument();
    expect(screen.getByText('忽略原因：上一轮已忽略')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '忽略' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '解除忽略' }));
    await waitFor(() => expect(consistency.deleteIgnore).toHaveBeenCalledWith(WORK_ID, FINGERPRINT));
    await waitFor(() => expect(screen.queryByText('已忽略 1 条')).toBeNull());
  });

  it('falls back to local rules with an explicit source label when the server rejects', async () => {
    const consistency = makeConsistency({
      check: vi.fn(async () => { throw new Error('角色称呼规则未开启'); })
    });
    renderSection({}, consistency);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: '检查本章' }));
    await waitFor(() => expect(screen.getByText(/检查完成：2 条问题/)).toBeInTheDocument());

    expect(screen.getByText('本地兜底')).toBeInTheDocument();
    expect(screen.getByText(/服务端角色称呼规则未开启或不可用/)).toBeInTheDocument();

    const items = screen.getAllByRole('listitem').filter((item) => item.getAttribute('data-severity'));
    expect(items[0]?.getAttribute('data-severity')).toBe('P1');

    fireEvent.change(screen.getAllByLabelText(/忽略原因/)[0]!, { target: { value: '作者确认' } });
    fireEvent.click(screen.getAllByRole('button', { name: '忽略' })[0]!);
    await waitFor(() => expect(screen.getByText('本地忽略统计')).toBeInTheDocument());
    expect(screen.getByText(/归档角色出场：1 次/)).toBeInTheDocument();
    expect(consistency.putIgnore).not.toHaveBeenCalled();
  });

  it('degrades to the chapter start when a legacy finding has no paragraph location', async () => {
    const consistency = makeConsistency({
      check: vi.fn(async () => ({
        run: runOf(),
        findings: [serverFinding({ paragraph_pid: null, offset: null, length: null })]
      }))
    });
    renderSection({}, consistency);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: '检查本章' }));
    await waitFor(() => expect(screen.getByText(/检查完成：1 条问题/)).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: '跳转' }));
    expect(jumpToParagraphOffset).toHaveBeenCalledWith(null, 0, 0);
  });

  it('groups full-book server results by chapter title and opens the target chapter', async () => {
    const loadTree = vi.fn().mockResolvedValue({
      work: { id: WORK_ID, title: '作品' },
      volumes: [],
      chapters: [
        { id: 'chapter-1', title: '第一章 雨夜' },
        { id: 'chapter-2', title: '第二章 旧信' }
      ]
    });
    const onOpenChapter = vi.fn();
    const consistency = makeConsistency({
      check: vi.fn(async () => ({
        run: runOf({ scope: 'work' }),
        findings: [
          serverFinding({ id: 'f-1', chapter_id: 'chapter-1', message: '第一章命中' }),
          serverFinding({ id: 'f-2', chapter_id: 'chapter-2', message: '第二章命中' })
        ]
      }))
    });
    renderSection({
      loadTree: loadTree as never,
      onOpenChapter
    }, consistency);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: '全书' }));
    fireEvent.click(screen.getByRole('button', { name: '检查全书' }));

    expect(await screen.findByText(/第一章 雨夜/)).toBeInTheDocument();
    expect(screen.getByText(/第二章 旧信/)).toBeInTheDocument();
    expect(consistency.check).toHaveBeenCalledWith(WORK_ID, { scope: 'work', rules: DEFAULT_RULES });

    const jumps = screen.getAllByRole('button', { name: '跳转' });
    fireEvent.click(jumps[1]!);
    expect(onOpenChapter).toHaveBeenCalledWith('chapter-2');
  });
});
