import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ConsistencyFinding, ConsistencyRun } from '@storyforge/contracts';
import { ConsistencyPanel } from './consistency-panel';
import type { ConsistencyClient } from './consistency-client';

// W25a F3 §2.10 一致性共用页面：按规则灰度、结果分组、忽略需原因、修复与忽略统计。

const workId = 'work-1';
const now = new Date().toISOString();

function run(overrides: Partial<ConsistencyRun> = {}): ConsistencyRun {
  return {
    id: 'r1',
    work_id: workId,
    scope: 'work',
    rules: ['chapter_empty'],
    rule_version: 'v1',
    status: 'succeeded',
    summary: { total: 1, by_rule: { chapter_empty: 1 }, duration_ms: 12 },
    created_by: 'a1',
    created_at: now,
    finished_at: now,
    ...overrides
  };
}

function finding(overrides: Partial<ConsistencyFinding> = {}): ConsistencyFinding {
  return {
    id: 'f1',
    run_id: 'r1',
    rule_code: 'chapter_empty',
    severity: 'P2',
    entity_type: 'chapter',
    entity_id: 'c1',
    chapter_id: 'c1',
    paragraph_pid: null,
    offset: null,
    length: null,
    message: '章节「第一章」没有任何正文内容',
    suggestion: '补充正文，或删除这个空章',
    status: 'open',
    fingerprint: 'a'.repeat(64),
    ignore_count: 0,
    suppressed: false,
    created_at: now,
    jump: { tab: 'write', chapter_id: 'c1', node_id: null },
    ...overrides
  };
}

function makeClient() {
  const check = vi.fn(async () => ({ run: run(), findings: [finding()] }));
  const listRuns = vi.fn(async () => ({ runs: [run()] }));
  const listFindings = vi.fn(async () => ({ findings: [finding()] }));
  const patchFinding = vi.fn(async (..._args: unknown[]) => ({
    finding: finding({ status: 'ignored', ignore_count: 1 })
  }));
  const ignoreStats = vi.fn(async () => ({
    stats: [
      { rule_code: 'chapter_empty' as const, fingerprint: 'a'.repeat(64), ignore_count: 1, last_ignored_at: now }
    ]
  }));
  return {
    client: { check, listRuns, listFindings, patchFinding, ignoreStats } as unknown as ConsistencyClient,
    check,
    listRuns,
    patchFinding,
    ignoreStats,
    listFindings
  };
}

describe('ConsistencyPanel · W2 5c 角色称呼规则组', () => {
  it('does not render the character group when editor.consistencyChapter is off', () => {
    const mocks = makeClient();
    render(<ConsistencyPanel workId={workId} client={mocks.client} chapterId="c1" />);
    expect(screen.queryByText('角色称呼')).toBeNull();
    expect(screen.getByRole('heading', { name: '一致性检查' })).toBeInTheDocument();
  });

  it('renders the character group and chapter header when the flag is on', async () => {
    localStorage.setItem('editor.consistencyChapter', 'true');
    const mocks = makeClient();
    const listCharacters = vi.fn().mockResolvedValue({ items: [], next_cursor: null });
    const characterClient = { listCharacters };
    render(
      <ConsistencyPanel
        workId={workId}
        client={mocks.client}
        chapterId="c1"
        characterClient={characterClient as never}
      />
    );
    expect(screen.getByRole('heading', { name: '一致性检查 · 本章' })).toBeInTheDocument();
    expect(screen.getByText('角色称呼')).toBeInTheDocument();
    await waitFor(() => expect(listCharacters).toHaveBeenCalled());
    localStorage.removeItem('editor.consistencyChapter');
  });
});

describe('ConsistencyPanel', () => {
  it('开始检查按选中规则执行并展示分组与严重度', async () => {
    const mocks = makeClient();
    render(<ConsistencyPanel workId={workId} client={mocks.client} defaultRules={['chapter_empty']} />);
    await waitFor(() => expect(mocks.listRuns).toHaveBeenCalled());
    await userEvent.click(screen.getByRole('button', { name: '开始检查' }));
    await waitFor(() =>
      expect(mocks.check).toHaveBeenCalledWith(workId, { scope: 'work', rules: ['chapter_empty'] })
    );
    expect(await screen.findByText('章节「第一章」没有任何正文内容')).toBeInTheDocument();
    expect(screen.getByText('补充正文，或删除这个空章')).toBeInTheDocument();
    expect(screen.getByText('P2')).toBeInTheDocument();
  });

  it('忽略必须填写原因，填写后调用 patchFinding 并刷新统计', async () => {
    const mocks = makeClient();
    render(<ConsistencyPanel workId={workId} client={mocks.client} defaultRules={['chapter_empty']} />);
    await userEvent.click(screen.getByRole('button', { name: '开始检查' }));
    const ignoreButton = await screen.findByRole('button', { name: '忽略' });
    await userEvent.click(ignoreButton);
    expect(await screen.findByText('忽略前请填写原因')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/忽略原因/), '有意留白');
    await userEvent.click(screen.getByRole('button', { name: '忽略' }));
    await waitFor(() =>
      expect(mocks.patchFinding).toHaveBeenCalledWith(workId, 'f1', {
        status: 'ignored',
        ignore_reason: '有意留白'
      })
    );
    expect(await screen.findByText('已忽略')).toBeInTheDocument();
  });

  it('展示忽略统计（按作品保留）', async () => {
    const mocks = makeClient();
    render(<ConsistencyPanel workId={workId} client={mocks.client} />);
    expect(await screen.findByText(/忽略统计（按作品保留）/)).toBeInTheDocument();
    expect(await screen.findByText('章节为空：1 次')).toBeInTheDocument();
  });

  // W22：章节右键「一致性检查（本章）」复用本页与 W25a 端点，按章检查（耗时「中」）
  it('W22: 传入 chapterId 时按章检查，并提示耗时「中」', async () => {
    const mocks = makeClient();
    render(
      <ConsistencyPanel workId={workId} client={mocks.client} chapterId="chapter-9" defaultRules={['chapter_empty']} />
    );
    expect(screen.getByText(/本章检查（预计耗时：中）/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '开始检查' }));
    await waitFor(() =>
      expect(mocks.check).toHaveBeenCalledWith(workId, {
        scope: 'chapter',
        chapter_id: 'chapter-9',
        rules: ['chapter_empty']
      })
    );
  });
});
