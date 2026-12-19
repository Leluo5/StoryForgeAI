import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { parseDocument } from '@storyforge/editor-schema';
import { WorkReplaceDialog } from './work-replace-dialog';

const doc = parseDocument({
  type: 'doc',
  content: [
    { type: 'paragraph', attrs: { pid: '11111111-1111-4111-8111-111111111111' }, content: [{ type: 'text', text: '林墨来了。' }] }
  ]
}).toJSON();

const chapters = [
  { id: 'c1', title: '第一章 雨夜', version: 1 },
  { id: 'c2', title: '第二章 旧信', version: 2 }
];

function renderDialog(overrides: {
  getChapter?: ReturnType<typeof vi.fn>;
  saveChange?: ReturnType<typeof vi.fn>;
} = {}) {
  const getChapter = overrides.getChapter ?? vi.fn(async (_workId: string, id: string) => ({
    id,
    title: id === 'c1' ? '第一章 雨夜' : '第二章 旧信',
    version: id === 'c1' ? 1 : 2,
    document: doc
  }));
  const saveChange = overrides.saveChange ?? vi.fn().mockResolvedValue({ change_id: 'x', server_version: 3, content_hash: 'h' });
  const onClose = vi.fn();
  const onApplied = vi.fn();
  render(
    <WorkReplaceDialog
      workId="work-1"
      workTitle="长夜行"
      chapters={chapters}
      activeChapterId="c1"
      clientId="client-1"
      client={{ getChapter: getChapter as never, saveChange: saveChange as never }}
      onClose={onClose}
      onApplied={onApplied}
      onNotify={vi.fn()}
    />
  );
  return { getChapter, saveChange, onClose, onApplied };
}

async function scan(query = '林墨') {
  await userEvent.type(screen.getByLabelText('全书查找内容'), query);
  await userEvent.click(screen.getByRole('button', { name: '查找全书' }));
  await waitFor(() => expect(screen.getByText(/共 2 处 · 影响 2 章/)).toBeInTheDocument());
}

describe('WorkReplaceDialog (W4 6g)', () => {
  it('previews per chapter with zero writes and disables the currently open chapter', async () => {
    const { saveChange } = renderDialog();
    await scan();
    expect(saveChange).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: /第一章 雨夜/ })).toBeDisabled();
    expect(screen.getAllByText('当前打开的章节请先切走再替换').length).toBeGreaterThan(0);
  });

  it('requires selecting chapters and confirming the preview before executing', async () => {
    const { saveChange, onApplied } = renderDialog();
    await scan();
    await userEvent.click(screen.getByRole('checkbox', { name: /第二章 旧信/ }));
    const applyButton = screen.getByRole('button', { name: /替换所选 1 章 · 1 处/ });
    expect(applyButton).toBeDisabled();
    await userEvent.click(screen.getByLabelText('我已核对预览'));
    expect(applyButton).toBeEnabled();
    await userEvent.click(applyButton);
    await waitFor(() => expect(saveChange).toHaveBeenCalledTimes(1));
    expect(saveChange.mock.calls[0]?.[1]).toBe('c2');
    expect(saveChange.mock.calls[0]?.[2]).toMatchObject({ base_version: 2, sequence: 1 });
    expect(onApplied).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText(/成功 1 章 · 失败 0 章/)).toBeInTheDocument());
  });

  it('skips chapters modified after preview without rolling back successful ones', async () => {
    let call = 0;
    const getChapter = vi.fn(async (_workId: string, id: string) => {
      call += 1;
      // 扫描时返回版本 2；执行前重新读取返回版本 3
      return {
        id,
        title: id === 'c1' ? '第一章 雨夜' : '第二章 旧信',
        version: id === 'c1' ? 1 : (call <= 2 ? 2 : 3),
        document: doc
      };
    });
    renderDialog({ getChapter });
    await scan();
    await userEvent.click(screen.getByRole('checkbox', { name: /第二章 旧信/ }));
    await userEvent.click(screen.getByLabelText('我已核对预览'));
    await userEvent.click(screen.getByRole('button', { name: /替换所选 1 章 · 1 处/ }));
    await waitFor(() => expect(screen.getByText(/预览后章节已修改/)).toBeInTheDocument());
  });

  it('rejects works over the 200-chapter budget', async () => {
    const many = Array.from({ length: 201 }, (_, index) => ({ id: `c${index}`, title: `章 ${index}`, version: 1 }));
    const getChapter = vi.fn();
    render(
      <WorkReplaceDialog
        workId="work-1" workTitle="长夜行" chapters={many} activeChapterId="c0" clientId="client-1"
        client={{ getChapter: getChapter as never, saveChange: vi.fn() as never }}
        onClose={vi.fn()} onApplied={vi.fn()} onNotify={vi.fn()}
      />
    );
    await userEvent.type(screen.getByLabelText('全书查找内容'), '林墨');
    await userEvent.click(screen.getByRole('button', { name: '查找全书' }));
    expect(screen.getByRole('alert')).toHaveTextContent('超过单次上限 200 章');
    expect(getChapter).not.toHaveBeenCalled();
  });
});
