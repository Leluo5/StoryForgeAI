import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { TimelineResponse } from '@storyforge/contracts';
import { TimelinePanel } from './timeline-panel';
import type { TimelineClient } from './timeline-client';

// W25a F2 §2.9 时间线视图：按章序展示、类型过滤、跳章节/节点、未定位提示。

const workId = 'work-1';
const chapters = [
  { id: 'c1', title: '第一章' },
  { id: 'c2', title: '第二章' }
];

const response: TimelineResponse = {
  chapters: [
    { id: 'c1', position: 0, title: '第一章' },
    { id: 'c2', position: 1, title: '第二章' }
  ],
  items: [
    {
      kind: 'chapter', id: 'c1', chapter_id: 'c1', position: 0, sort_key: -1,
      title: '第一章', summary: '', actors: [], time_point: null,
      jump: { tab: 'write', chapter_id: 'c1', node_id: null, paragraph_pid: null }
    },
    {
      kind: 'node', id: 'n1', chapter_id: 'c1', position: 0, sort_key: 1,
      title: '夜访', summary: '林远夜访贺兰策', actors: ['林远'], time_point: '第三日',
      jump: { tab: 'plot', chapter_id: 'c1', node_id: 'n1', paragraph_pid: 'p-1' }
    }
  ],
  undated: [
    {
      kind: 'node', id: 'n2', chapter_id: null, position: null, sort_key: 2,
      title: '未定位节点', summary: '', actors: [], time_point: null,
      jump: { tab: 'plot', chapter_id: null, node_id: 'n2', paragraph_pid: null }
    }
  ],
  undated_total: 201,
  range: { from: null, to: null }
};

function makeClient(result: TimelineResponse = response) {
  const get = vi.fn(async () => result);
  return { client: { get } as unknown as TimelineClient, get };
}

describe('TimelinePanel', () => {
  it('按章序展示条目与时间标签，未定位超限时提示收窄', async () => {
    const mocks = makeClient();
    render(<TimelinePanel workId={workId} client={mocks.client} chapters={chapters} />);
    expect(await screen.findByText('夜访')).toBeInTheDocument();
    expect(screen.getByText('时间标签：第三日')).toBeInTheDocument();
    expect(screen.getByText(/共 201 条，只展示前 200 条/)).toBeInTheDocument();
  });

  it('点击节点条目定位节点，点击章条目打开章节', async () => {
    const mocks = makeClient();
    const onOpenChapter = vi.fn();
    const onFocusNode = vi.fn();
    render(
      <TimelinePanel
        workId={workId}
        client={mocks.client}
        chapters={chapters}
        onOpenChapter={onOpenChapter}
        onFocusNode={onFocusNode}
      />
    );
    await userEvent.click(await screen.findByText('夜访'));
    expect(onFocusNode).toHaveBeenCalledWith('n1');
    const chapterItem = screen
      .getAllByRole('button')
      .find((button) => button.textContent?.includes('第 1 章 · 第一章'));
    expect(chapterItem).toBeTruthy();
    await userEvent.click(chapterItem!);
    await waitFor(() => expect(onOpenChapter).toHaveBeenCalledWith('c1'));
  });

  it('勾选类型后按 kinds 参数重新请求', async () => {
    const mocks = makeClient();
    render(<TimelinePanel workId={workId} client={mocks.client} chapters={chapters} />);
    await screen.findByText('夜访');
    await userEvent.click(screen.getByLabelText('关系'));
    await waitFor(() =>
      expect(mocks.get).toHaveBeenLastCalledWith(workId, expect.objectContaining({ kinds: 'chapter,node,foreshadow' }))
    );
  });
});
