import { useCallback, useEffect, useState, type JSX } from 'react';
import type { CurlModelImportInput, ModelConnectionSummary, ModelProvider } from '@storyforge/contracts';
import { ApiError } from '../api/client';
import { previewCurl, importCurl, replaceCurl } from './model-curl-client';
import './curl-import-dialog.css';

// ───────────────────────────── cURL 导入/替换弹窗（模型配置中心 P2b） ─────────────────────────────
// 三步流程：① 粘贴 cURL 文本 → ② 解析预览（仅脱敏摘要）→ ③ 确认创建/替换。
// 设计原则：
// - 预览只展示脱敏摘要（host/path/请求头名称/请求体字段/model/是否有凭据），
//   绝不展示请求头与请求体敏感值；
// - 导入完成提示「模板已加密保存，凭据不可回读」；
// - 替换模式仅重新粘贴连接模板，元数据仍可编辑（保留原条目元数据）。

/** 错误业务码 → 可读文案 */
const CURL_ERROR_LABEL: Record<string, string> = {
  CURL_PARSE_FAILED: '无法解析 cURL：请检查命令语法与引号配对',
  CURL_PROTOCOL_UNSUPPORTED: '不支持的协议：仅支持 http/https 的 POST 请求',
  CURL_ENDPOINT_BLOCKED: '该端点被安全策略阻止：不允许访问内网/本机/非标准端点',
  MODEL_ENCRYPTION_NOT_CONFIGURED: '服务端未配置加密密钥，无法安全保存连接模板',
  MODEL_CONNECTION_NOT_FOUND: '该模型不是 cURL 连接条目，无法替换模板',
  MODEL_DUPLICATE_ID: '模型标识已存在，请更换 model_id'
};

function curlErrorLabel(error: unknown): string {
  if (error instanceof ApiError) {
    const details = (error.details ?? {}) as { code?: string };
    const code = details.code ?? error.code;
    if (code && CURL_ERROR_LABEL[code]) return CURL_ERROR_LABEL[code];
  }
  return error instanceof Error ? error.message : 'cURL 处理失败，请稍后重试';
}

/** 鉴权方式可读文案 */
const AUTH_LABEL: Record<string, string> = {
  bearer: 'Bearer Token',
  api_key: 'API Key（请求头）',
  basic: 'Basic Auth',
  none: '无鉴权'
};

function authLabel(auth: string): string {
  return AUTH_LABEL[auth] ?? auth;
}

export interface CurlImportDialogProps {
  open: boolean;
  /** 导入模式：建议字段预填（来自预览） */
  mode: 'import';
  suggested?: { model_id: string; provider: ModelProvider } | undefined;
  onClose: () => void;
  /** 导入成功后回调（model_id 目录条目） */
  onImported?: (modelId: string) => void;
}

export interface CurlReplaceDialogProps {
  open: boolean;
  mode: 'replace';
  /** 要替换的模型条目 id */
  modelId: string;
  modelName: string;
  onClose: () => void;
  /** 替换成功后回调 */
  onReplaced?: () => void;
}

export type CurlDialogProps = CurlImportDialogProps | CurlReplaceDialogProps;

/** 摘要展示用的「字段名」行（仅名称/值标记，不含敏感值） */
function SummaryRow({ label, value, mono = false }: { label: string; value: string; mono?: boolean }): JSX.Element {
  return (
    <div className="curl-dialog__summary-row">
      <span className="curl-dialog__summary-label">{label}</span>
      <span className={`curl-dialog__summary-value${mono ? ' curl-dialog__summary-value--mono' : ''}`}>{value}</span>
    </div>
  );
}

/**
 * cURL 导入 / 连接模板替换弹窗。
 * 三步：粘贴 → 预览（脱敏）→ 确认。导入模式预填 model_id/provider（可改）；替换模式只换模板。
 */
export function CurlDialog(props: CurlDialogProps): JSX.Element | null {
  const { open, mode, onClose } = props;
  const [curl, setCurl] = useState('');
  const [preview, setPreview] = useState<ModelConnectionSummary | null>(null);
  const [name, setName] = useState('');
  const [modelId, setModelId] = useState('');
  const [provider, setProvider] = useState<ModelProvider>('other');
  const [busy, setBusy] = useState<'preview' | 'commit' | null>(null);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  // 打开时重置
  useEffect(() => {
    if (open) {
      setCurl('');
      setPreview(null);
      setName('');
      setModelId('');
      setProvider('other');
      setBusy(null);
      setError('');
      setDone(false);
      if (mode === 'import' && props.suggested) {
        setModelId(props.suggested.model_id);
        setProvider(props.suggested.provider as ModelProvider);
        setName(props.suggested.model_id);
      }
    }
  }, [open, mode]);

  const isReplace = mode === 'replace';

  /** 步骤 1→2：请求预览（脱敏摘要） */
  const handlePreview = useCallback(async () => {
    if (busy) return;
    const text = curl.trim();
    if (!text) {
      setError('请粘贴 cURL 命令');
      return;
    }
    setBusy('preview');
    setError('');
    try {
      const res = await previewCurl(text);
      setPreview(res.summary);
      if (!isReplace) {
        if (!modelId) setModelId(res.suggested.model_id);
        if (provider === 'other') setProvider(res.suggested.provider);
        if (!name) setName(res.suggested.model_id);
      }
    } catch (cause) {
      setPreview(null);
      setError(curlErrorLabel(cause));
    } finally {
      setBusy(null);
    }
  }, [busy, curl, isReplace, modelId, name, provider]);

  /** 步骤 2→3：确认创建 / 替换 */
  const handleCommit = useCallback(async () => {
    if (busy) return;
    if (isReplace) {
      setBusy('commit');
      setError('');
      try {
        await replaceCurl(props.modelId, curl.trim());
        setDone(true);
        props.onReplaced?.();
      } catch (cause) {
        setError(curlErrorLabel(cause));
      } finally {
        setBusy(null);
      }
      return;
    }
    if (!name.trim()) {
      setError('请填写模型名称');
      return;
    }
    if (!modelId.trim()) {
      setError('请填写模型标识');
      return;
    }
    setBusy('commit');
    setError('');
    try {
      const input: CurlModelImportInput = {
        curl: curl.trim(),
        name: name.trim(),
        model_id: modelId.trim()
      };
      const res = await importCurl(input);
      setDone(true);
      props.onImported?.(res.model_id);
    } catch (cause) {
      setError(curlErrorLabel(cause));
    } finally {
      setBusy(null);
    }
  }, [busy, isReplace, curl, name, modelId]);

  if (!open) return null;

  const canPreview = !busy && curl.trim().length > 0;
  const canCommit = !busy && preview !== null;

  return (
    <div className="curl-dialog__overlay" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="curl-dialog" role="dialog" aria-modal="true" aria-label={isReplace ? '替换连接模板' : '从 cURL 导入模型'}>
        <header className="curl-dialog__head">
          <h2 className="curl-dialog__title">{isReplace ? '替换连接模板' : '从 cURL 导入模型'}</h2>
          <button type="button" className="curl-dialog__close" aria-label="关闭" disabled={busy !== null} onClick={onClose}>×</button>
        </header>

        <p className="curl-dialog__hint">
          {isReplace
            ? '重新粘贴 cURL 命令以替换该条目的连接模板与凭据；模型元数据（名称/能力/价格）保持不变。'
            : '粘贴 OpenAI 兼容 Chat Completions 的 cURL 命令，系统将解析并脱敏预览；模板整体加密保存，凭据不可回读。'}
        </p>

        {/* 步骤 1：粘贴 */}
        <label className="curl-dialog__field">
          <span className="curl-dialog__field-label">cURL 命令</span>
          <textarea
            className="curl-dialog__textarea"
            value={curl}
            maxLength={16384}
            rows={6}
            placeholder={'curl -X POST https://api.example.com/v1/chat/completions \\\n  -H "Authorization: Bearer sk-xxx" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"model":"gpt-4o-mini","messages":[{"role":"user","content":"hi"}]}\''}
            disabled={busy !== null || done}
            onChange={(e) => { setCurl(e.target.value); setPreview(null); setError(''); }}
            aria-label="cURL 命令"
          />
        </label>

        {/* 步骤 1→2：解析预览按钮 */}
        <div className="curl-dialog__preview-actions">
          <button
            type="button"
            className="curl-dialog__primary"
            disabled={!canPreview || done}
            onClick={() => void handlePreview()}
          >
            {busy === 'preview' ? '解析中…' : '解析并预览'}
          </button>
        </div>

        {error && <p className="curl-dialog__error" role="alert">{error}</p>}

        {/* 步骤 2：脱敏摘要 */}
        {preview && (
          <div className="curl-dialog__summary" aria-label="连接摘要（脱敏）">
            <h3 className="curl-dialog__summary-title">连接摘要（脱敏，不含敏感值）</h3>
            <SummaryRow label="方法" value={preview.method} />
            <SummaryRow label="主机" value={preview.host} />
            <SummaryRow label="路径" value={preview.path} mono />
            <SummaryRow label="模型" value={preview.model} mono />
            <SummaryRow label="鉴权" value={authLabel(preview.auth)} />
            <SummaryRow label="凭据" value={preview.has_credential ? '含凭据（已加密，不可回读）' : '无凭据'} />
            <div className="curl-dialog__summary-list">
              <span className="curl-dialog__summary-label">请求头</span>
              <span className="curl-dialog__summary-value">{preview.headers.length > 0 ? preview.headers.join(', ') : '—'}</span>
            </div>
            <div className="curl-dialog__summary-list">
              <span className="curl-dialog__summary-label">请求体字段</span>
              <span className="curl-dialog__summary-value">{preview.body_fields.length > 0 ? preview.body_fields.join(', ') : '—'}</span>
            </div>
          </div>
        )}

        {/* 步骤 3：导入模式元数据（可编辑）；替换模式提示保留 */}
        {preview && !isReplace && (
          <div className="curl-dialog__meta">
            <label className="curl-dialog__field">
              <span className="curl-dialog__field-label">模型名称</span>
              <input type="text" className="curl-dialog__input" value={name} maxLength={80}
                disabled={busy !== null || done} onChange={(e) => setName(e.target.value)} />
            </label>
            <div className="curl-dialog__meta-grid">
              <label className="curl-dialog__field">
                <span className="curl-dialog__field-label">能力标识（model_id）</span>
                <input type="text" className="curl-dialog__input" value={modelId} maxLength={80}
                  disabled={busy !== null || done} onChange={(e) => setModelId(e.target.value)} />
              </label>
              <label className="curl-dialog__field">
                <span className="curl-dialog__field-label">厂商</span>
                <select className="curl-dialog__input" value={provider}
                  disabled={busy !== null || done} onChange={(e) => setProvider(e.target.value as ModelProvider)}>
                  <option value="openai">OpenAI</option>
                  <option value="anthropic">Anthropic</option>
                  <option value="deepseek">DeepSeek</option>
                  <option value="mock">Mock</option>
                  <option value="coze">Coze</option>
                  <option value="flowise">Flowise</option>
                  <option value="other">其他</option>
                </select>
              </label>
            </div>
          </div>
        )}

        {done && (
          <p className="curl-dialog__done" role="status">
            {isReplace ? '连接模板已更新（凭据已加密保存，不可回读）' : '模型已创建，连接模板已加密保存（凭据不可回读）'}
          </p>
        )}

        {/* 步骤 2→3：确认 */}
        {preview && !done && (
          <div className="curl-dialog__actions">
            <button type="button" className="curl-dialog__secondary" disabled={busy !== null} onClick={onClose}>取消</button>
            <button type="button" className="curl-dialog__primary" disabled={!canCommit} onClick={() => void handleCommit()}>
              {busy === 'commit' ? (isReplace ? '替换中…' : '创建中…') : (isReplace ? '确认替换' : '确认创建')}
            </button>
          </div>
        )}

        {preview && done && (
          <div className="curl-dialog__actions">
            <button type="button" className="curl-dialog__primary" onClick={onClose}>完成</button>
          </div>
        )}
      </div>
    </div>
  );
}

/** 便捷导出：导入弹窗 */
export function CurlImportDialog(props: CurlImportDialogProps): JSX.Element | null {
  return <CurlDialog {...props} />;
}

/** 便捷导出：替换弹窗 */
export function CurlReplaceDialog(props: CurlReplaceDialogProps): JSX.Element | null {
  return <CurlDialog {...props} />;
}
