import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { schema } from '@storyforge/editor-schema';
import type { ChapterDraftOrigin } from '@storyforge/contracts';
import { DraftOriginBadge } from './draft-origin-badge';
import { DRAFT_SOURCE_LABEL, draftOriginLabel, paragraphPidAt } from './draft-origin';
import type { DraftOriginClient } from './draft-origin-client';

const workId = '11111111-1111-4111-8111-111111111111';
const chapterId = '22222222-2222-4222-8222-222222222222';
const pid = '33333333-3333-4333-8333-333333333333';
const now = new Date().toISOString();

function origin(overrides: Partial<ChapterDraftOrigin> = {}): ChapterDraftOrigin {
  return {
    id: crypto.randomUUID(),
    work_id: workId,
    chapter_id: chapterId,
    paragraph_pid: pid,
    source_type: 'ai_task',
    source_id: crypto.randomUUID(),
    from_version: 3,
    to_version: 4,
    summary: '接受 AI 修订',
    created_at: now,
    superseded_at: null,
    ...overrides
  };
}

function doc() {
  return schema.node('doc', null, [
    schema.node('paragraph', { pid }, [schema.text('雨夜')]),
    schema.node('paragraph', { pid: 'p2' }, [schema.text('黎明')])
  ]);
}

function client(overrides: Partial<DraftOriginClient> = {}): DraftOriginClient {
  return {
    list: vi.fn(async () => ({ chapter_id: chapterId, origins: [origin()] })),
    history: vi.fn(async () => ({ chapter_id: chapterId, paragraph_pid: pid, origins: [origin()] })),
    ...overrides
  };
}

beforeEach(() => {
  localStorage.clear();
});

describe('draft-origin 纯函数', () => {
  it('按光标位置向上定位段落 pid', () => {
    const document = doc();
    expect(paragraphPidAt(document, 1)).toBe(pid);
    // 第二段内容起点 5、段落末尾 7
    expect(paragraphPidAt(document, 5)).toBe('p2');
    expect(paragraphPidAt(document, 7)).toBe('p2');
  });

  it('来源文案：无记录未知，带版本区间', () => {
    expect(draftOriginLabel(undefined)).toBe('未知');
    expect(draftOriginLabel({ source_type: 'manual', from_version: 2, to_version: 2 })).toBe('手工 · v2');
    expect(draftOriginLabel({ source_type: 'ai_task', from_version: 1, to_version: 2 })).toBe('AI 任务 · v1→v2');
    expect(DRAFT_SOURCE_LABEL.import).toBe('导入');
  });
});

describe('DraftOriginBadge', () => {
  it('开关关闭时不渲染也不请求', () => {
    const api = client();
    render(<DraftOriginBadge workId={workId} chapterId={chapterId} pid={pid} client={api} />);
    expect(screen.queryByLabelText('段落来源')).toBeNull();
    expect(api.list).not.toHaveBeenCalled();
  });

  it('开关打开显示当前来源并可展开历史', async () => {
    localStorage.setItem('plot.draftTrace', '1');
    const api = client();
    render(<DraftOriginBadge workId={workId} chapterId={chapterId} pid={pid} client={api} />);
    expect(await screen.findByText('来源：AI 任务 · v3→v4')).toBeVisible();
    expect(api.list).toHaveBeenCalledWith(workId, chapterId, pid);

    fireEvent.click(screen.getByRole('button', { name: '历史' }));
    await waitFor(() => expect(api.history).toHaveBeenCalledWith(workId, chapterId, pid));
    expect(await screen.findByLabelText('来源历史')).toBeVisible();
  });

  it('无记录显示未知', async () => {
    localStorage.setItem('plot.draftTrace', '1');
    render(
      <DraftOriginBadge
        workId={workId}
        chapterId={chapterId}
        pid={pid}
        client={client({ list: vi.fn(async () => ({ chapter_id: chapterId, origins: [] })) })}
      />
    );
    expect(await screen.findByText('来源：未知')).toBeVisible();
  });
});
