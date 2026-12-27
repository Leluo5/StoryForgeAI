import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ApiError } from '../api/client';
import { CurlDialog } from './curl-import-dialog';
import { previewCurl, importCurl, replaceCurl } from './model-curl-client';

vi.mock('../api/client', () => ({
  ApiError: class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly code: string,
      message: string,
      public readonly details: unknown,
      public readonly requestId: string
    ) {
      super(message);
    }
  }
}));
vi.mock('./model-curl-client', () => ({
  previewCurl: vi.fn(),
  importCurl: vi.fn(),
  replaceCurl: vi.fn()
}));

const MODEL_ID = '11111111-1111-4111-8111-111111111111';

const summary = {
  method: 'POST',
  host: 'api.example-llm.com',
  path: '/v1/chat/completions',
  headers: ['Authorization', 'Content-Type'],
  body_fields: ['model', 'messages'],
  model: 'gpt-4o-mini',
  auth: 'bearer' as const,
  has_credential: true
};

const CURL = 'curl -X POST https://api.example-llm.com/v1/chat/completions';

function apiError(code: string, message: string, status = 422): ApiError {
  return new ApiError(status, 'VALIDATION_ERROR', message, { code }, 'req-1');
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('CurlDialog 导入模式（三步）', () => {
  it('从粘贴到预览再到确认创建，预览只展示脱敏摘要', async () => {
    vi.mocked(previewCurl).mockResolvedValue({ summary, suggested: { model_id: 'gpt-4o-mini', provider: 'openai' } });
    vi.mocked(importCurl).mockResolvedValue({ model_id: MODEL_ID, connection_type: 'curl_openai_chat', summary });
    const user = userEvent.setup();

    render(<CurlDialog open mode="import" onClose={() => {}} onImported={vi.fn()} />);

    // 步骤 1：粘贴 cURL
    const textarea = screen.getByLabelText('cURL 命令');
    await user.type(textarea, CURL);

    // 步骤 2：解析并预览
    await user.click(screen.getByRole('button', { name: '解析并预览' }));
    expect(previewCurl).toHaveBeenCalledWith(CURL);

    // 预览展示脱敏摘要：主机/路径/模型/鉴权/凭据，不含敏感值
    expect(screen.getByText('api.example-llm.com')).toBeInTheDocument();
    expect(screen.getByText('/v1/chat/completions')).toBeInTheDocument();
    expect(screen.getByText('gpt-4o-mini')).toBeInTheDocument();
    expect(screen.getByText('Bearer Token')).toBeInTheDocument();
    expect(screen.getByText(/含凭据/)).toBeInTheDocument();
    expect(screen.getByText('Authorization, Content-Type')).toBeInTheDocument();
    expect(screen.getByText('model, messages')).toBeInTheDocument();
    // 绝不展示敏感值
    expect(screen.queryByText(/sk-xxx|Bearer sk/)).not.toBeInTheDocument();

    // 步骤 3：确认创建
    await user.click(screen.getByRole('button', { name: '确认创建' }));
    expect(importCurl).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'gpt-4o-mini', model_id: 'gpt-4o-mini' })
    );

    // 完成提示：模板已加密保存，凭据不可回读
    expect(screen.getAllByText(/凭据不可回读/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/模型已创建，连接模板已加密保存/)).toBeInTheDocument();
  });

  it('解析失败映射为可读错误，不展示摘要', async () => {
    vi.mocked(previewCurl).mockRejectedValue(apiError('CURL_PARSE_FAILED', '无法解析'));
    const user = userEvent.setup();

    render(<CurlDialog open mode="import" onClose={() => {}} />);

    await user.type(screen.getByLabelText('cURL 命令'), 'not a curl');
    await user.click(screen.getByRole('button', { name: '解析并预览' }));

    expect(screen.getByRole('alert')).toHaveTextContent('无法解析 cURL');
    expect(screen.queryByText('连接摘要（脱敏，不含敏感值）')).not.toBeInTheDocument();
  });

  it('空文本禁止解析', async () => {
    const user = userEvent.setup();
    render(<CurlDialog open mode="import" onClose={() => {}} />);

    expect(screen.getByRole('button', { name: '解析并预览' })).toBeDisabled();
  });
});

describe('CurlDialog 替换模式', () => {
  it('重新粘贴并替换连接模板，保留元数据语义', async () => {
    vi.mocked(previewCurl).mockResolvedValue({ summary, suggested: { model_id: 'gpt-4o-mini', provider: 'openai' } });
    vi.mocked(replaceCurl).mockResolvedValue({ model_id: MODEL_ID, summary });
    const user = userEvent.setup();

    render(<CurlDialog open mode="replace" modelId={MODEL_ID} modelName="示例" onClose={() => {}} onReplaced={vi.fn()} />);

    await user.type(screen.getByLabelText('cURL 命令'), CURL);
    await user.click(screen.getByRole('button', { name: '解析并预览' }));
    await user.click(screen.getByRole('button', { name: '确认替换' }));

    expect(replaceCurl).toHaveBeenCalledWith(MODEL_ID, CURL);
    expect(screen.getByText(/连接模板已更新/)).toBeInTheDocument();
  });

  it('非 cURL 条目报错映射', async () => {
    vi.mocked(previewCurl).mockResolvedValue({ summary, suggested: { model_id: 'gpt-4o-mini', provider: 'openai' } });
    vi.mocked(replaceCurl).mockRejectedValue(apiError('MODEL_CONNECTION_NOT_FOUND', '非 cURL 条目', 404));
    const user = userEvent.setup();

    render(<CurlDialog open mode="replace" modelId={MODEL_ID} modelName="示例" onClose={() => {}} />);

    await user.type(screen.getByLabelText('cURL 命令'), CURL);
    await user.click(screen.getByRole('button', { name: '解析并预览' }));
    await user.click(screen.getByRole('button', { name: '确认替换' }));

    expect(screen.getByRole('alert')).toHaveTextContent('不是 cURL 连接条目');
  });
});
