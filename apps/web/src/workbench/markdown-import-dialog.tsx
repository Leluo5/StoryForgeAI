import { useState } from 'react';
import { Button, Modal } from '@storyforge/ui';
import type { WorkImportRequest, WorkImportResponse } from '@storyforge/contracts';
import { importMarkdown } from '../works/writing-client';
import { summarizeImport, type ImportDraftVolume } from './markdown-import';
import './chapter-navigation.css';

// W19 T08 · 拖入导入预览（工作台强化设计 §七）
// 先预览卷/章与字数，作者确认后一次请求落库；失败整批回滚，不产生「半章」。
interface Props {
  workId: string;
  draft: ImportDraftVolume[];
  onClose(): void;
  onImported(result: WorkImportResponse): void;
  /** 测试注入 */
  submit?: (workId: string, input: WorkImportRequest) => Promise<WorkImportResponse>;
}

export function MarkdownImportDialog({ workId, draft, onClose, onImported, submit = importMarkdown }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const summary = summarizeImport(draft);

  async function confirm(): Promise<void> {
    setBusy(true);
    setError('');
    try {
      const result = await submit(workId, {
        volumes: draft.map((volume) => ({
          title: volume.title,
          chapters: volume.chapters.map((chapter) => ({ title: chapter.title, markdown: chapter.markdown }))
        })),
        dry_run: false
      });
      onImported(result);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '导入失败，未写入任何章节');
    } finally {
      setBusy(false);
    }
  }

  return <Modal open onClose={onClose} title="导入预览">
    <div className="markdown-import">
      <p>将新建 {summary.volumeCount} 个卷、{summary.chapterCount} 个章节，共约 {summary.characters} 字。</p>
      <ul className="markdown-import__list">
        {draft.map((volume) => <li key={volume.title}>
          <strong>{volume.title}</strong>
          <ul>
            {volume.chapters.map((chapter) => <li key={`${volume.title}-${chapter.title}`}>{chapter.title}</li>)}
          </ul>
        </li>)}
      </ul>
      <p className="markdown-import__hint">导入会整批成功或整批回滚；不改动既有章节顺序。</p>
      {error && <p role="alert">{error}</p>}
      <div className="markdown-import__actions">
        <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>取消</Button>
        <Button variant="primary" size="sm" onClick={() => void confirm()} disabled={busy || summary.chapterCount === 0}>
          {busy ? '导入中' : '确认导入'}
        </Button>
      </div>
    </div>
  </Modal>;
}
