import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EntryCreate, parseTags } from './entry-create';
import { knowledgeClient } from './knowledge-client';
import { ApiError } from '../api/client';

vi.mock('./knowledge-client', () => ({
  knowledgeClient: {
    createEntry: vi.fn(),
    detectType: vi.fn()
  }
}));

const createEntry = knowledgeClient.createEntry as ReturnType<typeof vi.fn>;
const detectType = knowledgeClient.detectType as ReturnType<typeof vi.fn>;

const detailResponse = {
  kind: 'entry',
  id: 'entry-1',
  entry_type: 'article',
  title: '测试标题',
  excerpt: '摘要',
  tags: [],
  structure_status: 'pending',
  favorite: false,
  pinned: false,
  created_at: '2026-11-24T00:00:00.000Z',
  updated_at: '2026-11-24T00:00:00.000Z',
  original_text: '正文',
  structured: null,
  outline: null,
  version: 1,
  content_hash: 'h'
};

// R13：高置信默认响应（≥0.75 → 直接 auto 创建），保持既有 auto 用例行为不变
const highConfidenceResponse = {
  type: 'article',
  confidence: 0.9,
  reasons: ['正文包含典型文章特征'],
  warnings: []
};

describe('parseTags', () => {
  it('splits by comma / Chinese comma / ideographic comma / newline', () => {
    expect(parseTags('世界观, 人物、组织\n地点')).toEqual(['世界观', '人物', '组织', '地点']);
  });

  it('trims and dedupes case-insensitively', () => {
    expect(parseTags(' 人物 , 人物 , 人物 ')).toEqual(['人物']);
  });

  it('returns empty for blank input', () => {
    expect(parseTags('  ')).toEqual([]);
  });
});

describe('EntryCreate', () => {
  beforeEach(() => {
    createEntry.mockReset();
    detectType.mockReset();
    detectType.mockResolvedValue(highConfidenceResponse);
  });

  it('disables submit until title and text are filled', async () => {
    render(<EntryCreate scope="global" />);
    const submit = screen.getByRole('button', { name: '录入素材' });
    expect(submit).toBeDisabled();
    await userEvent.type(screen.getByLabelText('标题'), 'T');
    await userEvent.type(screen.getByLabelText('正文'), 'B');
    expect(submit).toBeEnabled();
  });

  it('submits with scope and text, defaulting type to auto', async () => {
    createEntry.mockResolvedValue(detailResponse);
    render(<EntryCreate scope="global" />);
    await userEvent.type(screen.getByLabelText('标题'), '我的标题');
    await userEvent.type(screen.getByLabelText('正文'), '正文内容');
    await userEvent.click(screen.getByRole('button', { name: '录入素材' }));

    await waitFor(() => expect(createEntry).toHaveBeenCalledTimes(1));
    expect(createEntry).toHaveBeenCalledWith(expect.objectContaining({
      scope: 'global',
      text: '正文内容',
      title: '我的标题'
    }));
    expect(createEntry.mock.calls[0]![0]).not.toHaveProperty('entry_type');
  });

  it('includes work_id and entry_type when selected', async () => {
    createEntry.mockResolvedValue(detailResponse);
    render(<EntryCreate scope="work" workId="work-9" />);
    await userEvent.type(screen.getByLabelText('标题'), 'T');
    await userEvent.type(screen.getByLabelText('正文'), 'B');
    await userEvent.click(screen.getByRole('radio', { name: '论文' }));
    await userEvent.click(screen.getByRole('button', { name: '录入素材' }));

    await waitFor(() => expect(createEntry).toHaveBeenCalledTimes(1));
    expect(createEntry).toHaveBeenCalledWith(expect.objectContaining({
      scope: 'work',
      work_id: 'work-9',
      entry_type: 'paper'
    }));
  });

  it('includes parsed tags when provided', async () => {
    createEntry.mockResolvedValue(detailResponse);
    render(<EntryCreate scope="global" />);
    await userEvent.type(screen.getByLabelText('标题'), 'T');
    await userEvent.type(screen.getByLabelText('正文'), 'B');
    await userEvent.type(screen.getByLabelText('标签（可选，逗号分隔）'), '世界观, 人物');
    await userEvent.click(screen.getByRole('button', { name: '录入素材' }));

    await waitFor(() => expect(createEntry).toHaveBeenCalledTimes(1));
    expect(createEntry).toHaveBeenCalledWith(expect.objectContaining({
      tags: ['世界观', '人物']
    }));
  });

  it('shows an error message on duplicate conflict', async () => {
    createEntry.mockRejectedValue(new ApiError(409, 'KNOWLEDGE_ENTRY_DUPLICATE', '素材已存在', { current_version: 3 }, 'rq'));
    render(<EntryCreate scope="global" />);
    await userEvent.type(screen.getByLabelText('标题'), 'T');
    await userEvent.type(screen.getByLabelText('正文'), 'B');
    await userEvent.click(screen.getByRole('button', { name: '录入素材' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('版本冲突'));
    expect(screen.getByRole('alert')).toHaveTextContent('3');
  });

  it('calls onCreated with the new entry id on success', async () => {
    createEntry.mockResolvedValue(detailResponse);
    const onCreated = vi.fn();
    render(<EntryCreate scope="global" onCreated={onCreated} />);
    await userEvent.type(screen.getByLabelText('标题'), 'T');
    await userEvent.type(screen.getByLabelText('正文'), 'B');
    await userEvent.click(screen.getByRole('button', { name: '录入素材' }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('entry-1'));
  });

  it('resets the form after successful creation', async () => {
    createEntry.mockResolvedValue(detailResponse);
    render(<EntryCreate scope="global" />);
    await userEvent.type(screen.getByLabelText('标题'), 'T');
    await userEvent.type(screen.getByLabelText('正文'), 'B');
    await userEvent.click(screen.getByRole('button', { name: '录入素材' }));

    await waitFor(() => expect(screen.getByLabelText('标题')).toHaveValue(''));
    expect(screen.getByLabelText('正文')).toHaveValue('');
  });
});

describe('EntryCreate R13 判定确认框', () => {
  beforeEach(() => {
    createEntry.mockReset();
    detectType.mockReset();
    detectType.mockResolvedValue(highConfidenceResponse);
    createEntry.mockResolvedValue(detailResponse);
  });

  const fillForm = async (): Promise<void> => {
    await userEvent.type(screen.getByLabelText('标题'), 'T');
    await userEvent.type(screen.getByLabelText('正文'), 'B');
  };

  it('高置信（≥0.75）：直接以 auto 创建，不弹确认框', async () => {
    detectType.mockResolvedValue({ type: 'article', confidence: 0.9, reasons: ['x'], warnings: [] });
    render(<EntryCreate scope="global" />);
    await fillForm();
    await userEvent.click(screen.getByRole('button', { name: '录入素材' }));

    await waitFor(() => expect(createEntry).toHaveBeenCalledTimes(1));
    expect(createEntry.mock.calls[0]![0]).not.toHaveProperty('entry_type');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('中置信（0.5~0.75）：弹确认框展示推荐类型与判定理由，不自动创建', async () => {
    detectType.mockResolvedValue({
      type: 'character',
      confidence: 0.6,
      reasons: ['文本出现人名与性格描述'],
      warnings: []
    });
    render(<EntryCreate scope="global" />);
    await fillForm();
    await userEvent.click(screen.getByRole('button', { name: '录入素材' }));

    await waitFor(() => expect(detectType).toHaveBeenCalledTimes(1));
    expect(createEntry).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toHaveTextContent('角色档案');
    expect(screen.getByRole('dialog')).toHaveTextContent('60%');
    expect(screen.getByRole('dialog')).toHaveTextContent('文本出现人名与性格描述');
  });

  it('中置信·接受：以 auto 创建', async () => {
    detectType.mockResolvedValue({ type: 'character', confidence: 0.6, reasons: ['r'], warnings: [] });
    render(<EntryCreate scope="global" />);
    await fillForm();
    await userEvent.click(screen.getByRole('button', { name: '录入素材' }));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());

    await userEvent.click(screen.getByRole('button', { name: '接受' }));
    await waitFor(() => expect(createEntry).toHaveBeenCalledTimes(1));
    expect(createEntry.mock.calls[0]![0]).not.toHaveProperty('entry_type');
  });

  it('中置信·改判：以推荐类型创建（manual 来源）', async () => {
    detectType.mockResolvedValue({ type: 'character', confidence: 0.6, reasons: ['r'], warnings: [] });
    render(<EntryCreate scope="global" />);
    await fillForm();
    await userEvent.click(screen.getByRole('button', { name: '录入素材' }));
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());

    await userEvent.click(screen.getByRole('button', { name: '改判为推荐类型' }));
    await waitFor(() => expect(createEntry).toHaveBeenCalledTimes(1));
    expect(createEntry).toHaveBeenCalledWith(expect.objectContaining({ entry_type: 'character' }));
  });

  it('低置信（<0.5）：不强推，提示用户手选', async () => {
    detectType.mockResolvedValue({ type: 'paper', confidence: 0.3, reasons: ['r'], warnings: [] });
    render(<EntryCreate scope="global" />);
    await fillForm();
    await userEvent.click(screen.getByRole('button', { name: '录入素材' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('置信度较低'));
    expect(createEntry).not.toHaveBeenCalled();
  });
});
