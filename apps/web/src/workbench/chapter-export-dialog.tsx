import { useEffect, useMemo, useState } from 'react';
import {
  chapterExportFileName,
  chapterToMarkdown,
  chapterToPlainText,
  downloadTextFile
} from './chapter-export';
import { getChapter } from '../works/writing-client';
import './chapter-export-dialog.css';

// ───────────────────────────── W3 · 6e 章导出预览 ─────────────────────────────
// 真源：产品方案 §7.4。
// 导出前先 flush；失败时提示可重试，也允许「仍然导出」但明确标注可能缺少最新改动。
// 预览与导出同源（同一份序列化结果），预览截断只影响展示，不影响下载内容。

const PREVIEW_LIMIT = 2000;

export interface ChapterExportDialogProps {
  workId: string;
  workTitle: string;
  chapterId: string;
  chapterTitle: string;
  client?: { getChapter: typeof getChapter } | undefined;
  onFlush?: (() => Promise<boolean> | boolean) | undefined;
  onClose(): void;
  onNotify?: ((message: string) => void) | undefined;
}

type ExportFormat = 'markdown' | 'text';
type FlushState = 'pending' | 'ok' | 'failed';

export function ChapterExportDialog(props: ChapterExportDialogProps) {
  const {
    workId, workTitle, chapterId, chapterTitle,
    client = { getChapter },
    onFlush,
    onClose,
    onNotify
  } = props;
  const [format, setFormat] = useState<ExportFormat>('markdown');
  const [chapter, setChapter] = useState<{ title: string; document: unknown } | null>(null);
  const [dataError, setDataError] = useState('');
  const [flushState, setFlushState] = useState<FlushState>('pending');
  const [allowStale, setAllowStale] = useState(false);
  const [loading, setLoading] = useState(true);

  const runFlush = (): void => {
    setFlushState('pending');
    Promise.resolve(onFlush ? onFlush() : true)
      .then((ok) => setFlushState(ok ? 'ok' : 'failed'))
      .catch(() => setFlushState('failed'));
  };

  useEffect(() => {
    runFlush();
    // 只在本章打开时 flush 一次；重试由按钮触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterId]);

  useEffect(() => {
    if (flushState === 'pending') return;
    let cancelled = false;
    setLoading(true);
    client.getChapter(workId, chapterId)
      .then((result) => {
        if (cancelled) return;
        setChapter({ title: result.title || chapterTitle, document: result.document });
        setDataError('');
      })
      .catch((cause) => {
        if (cancelled) return;
        setDataError(cause instanceof Error ? cause.message : '章节读取失败');
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [flushState, client, workId, chapterId, chapterTitle]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const content = useMemo(() => {
    if (!chapter) return '';
    return format === 'markdown'
      ? chapterToMarkdown({ title: chapter.title, document: chapter.document })
      : chapterToPlainText({ document: chapter.document });
  }, [chapter, format]);

  const blocked = flushState === 'failed' && !allowStale;
  const preview = content.length > PREVIEW_LIMIT ? content.slice(0, PREVIEW_LIMIT) : content;
  const extension = format === 'markdown' ? 'md' : 'txt';
  const filename = chapterExportFileName(workTitle, chapter?.title || chapterTitle, extension);
  const mime = format === 'markdown' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8';

  async function copy(): Promise<void> {
    if (blocked || !content) return;
    try {
      await navigator.clipboard.writeText(content);
      onNotify?.('已复制到剪贴板');
    } catch {
      onNotify?.('复制失败，请手动选择预览内容');
    }
  }

  function download(): void {
    if (blocked || !content) return;
    downloadTextFile(filename, content, { mime });
    onNotify?.(`已导出 ${filename}`);
  }

  return (
    <div className="chapter-export-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="chapter-export" role="dialog" aria-modal="true" aria-label="导出章节">
        <header className="chapter-export__head">
          <h2>导出章节</h2>
          <button type="button" onClick={onClose} aria-label="关闭导出">✕</button>
        </header>

        <div className="chapter-export__meta">
          <span>{chapter?.title || chapterTitle}</span>
          <span>{content.length} 字符</span>
        </div>

        {flushState === 'failed' ? (
          <div className="chapter-export__warning" role="alert">
            <p>最新改动可能尚未保存成功，导出的内容可能缺少这部分改动。</p>
            <div>
              <button type="button" onClick={runFlush}>重试保存</button>
              <button type="button" onClick={() => setAllowStale(true)}>仍然导出</button>
            </div>
          </div>
        ) : null}
        {flushState === 'pending' ? <p className="chapter-export__hint" role="status">正在保存最新改动…</p> : null}

        <div className="chapter-export__tabs" role="tablist" aria-label="导出格式">
          <button type="button" role="tab" aria-selected={format === 'markdown'} onClick={() => setFormat('markdown')}>Markdown</button>
          <button type="button" role="tab" aria-selected={format === 'text'} onClick={() => setFormat('text')}>纯文本</button>
        </div>

        {loading ? <p className="chapter-export__hint" role="status">正在读取章节…</p> : null}
        {dataError ? <p className="chapter-export__error" role="alert">{dataError}</p> : null}

        {/* 可滚动预览需保持键盘可达（WCAG 2.1.1；与 axe scrollable-region-focusable 同要求） */}
        {/* eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex */}
        <pre className="chapter-export__preview" aria-label="导出预览" tabIndex={0}>{preview || '（本章暂无正文）'}</pre>
        {content.length > PREVIEW_LIMIT ? (
          <p className="chapter-export__hint">预览已截断，导出文件包含全文。</p>
        ) : null}

        <footer className="chapter-export__actions">
          <span className="chapter-export__filename">{filename}</span>
          <button type="button" onClick={() => void copy()} disabled={blocked || loading || !content}>复制</button>
          <button type="button" className="primary" onClick={download} disabled={blocked || loading || !content}>下载</button>
          <button type="button" onClick={onClose}>取消</button>
        </footer>
      </div>
    </div>
  );
}
