import { useEffect, useState } from 'react';
import { Button, Modal } from '@storyforge/ui';
import type { ChapterStage } from '@storyforge/contracts';
import { updateChapterMeta } from '../works/writing-client';
import { CHAPTER_STAGE_LABELS } from './chapter-navigation-model';
import './chapter-navigation.css';

// W21 T06 · 章节阶段与目标字数编辑。
// 目标只影响导航进度点，不自动改写正文；阶段与待处理徽标分开展示。
interface Props {
  workId: string;
  chapterId: string;
  chapterTitle: string;
  stage: ChapterStage;
  wordTarget: number;
  onClose(): void;
  onSaved(): void;
  save?: typeof updateChapterMeta;
}

const STAGES: ChapterStage[] = ['draft', 'revising', 'pending_publish', 'published'];

export function ChapterMetaDialog({
  workId,
  chapterId,
  chapterTitle,
  stage,
  wordTarget,
  onClose,
  onSaved,
  save = updateChapterMeta
}: Props) {
  const [nextStage, setNextStage] = useState<ChapterStage>(stage);
  const [target, setTarget] = useState(String(wordTarget));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setNextStage(stage);
    setTarget(String(wordTarget));
  }, [stage, wordTarget]);

  async function submit(): Promise<void> {
    const parsed = Number(target);
    if (!Number.isInteger(parsed) || parsed < 0) {
      setError('目标字数必须是非负整数');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await save(workId, chapterId, { stage: nextStage, word_target: parsed });
      onSaved();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存章节元信息失败');
    } finally {
      setBusy(false);
    }
  }

  return <Modal open onClose={onClose} title={`${chapterTitle} · 元信息`}>
    <div className="chapter-meta">
      <label>
        <span>阶段</span>
        <select value={nextStage} onChange={(event) => setNextStage(event.target.value as ChapterStage)}>
          {STAGES.map((item) => <option key={item} value={item}>{CHAPTER_STAGE_LABELS[item]}</option>)}
        </select>
      </label>
      <label>
        <span>目标字数</span>
        <input type="number" min={0} step={100} value={target}
          onChange={(event) => setTarget(event.target.value)} />
      </label>
      <p className="chapter-meta__hint">目标为 0 时不显示进度点；调整目标不会改动正文。</p>
      {error && <p role="alert">{error}</p>}
      <div className="chapter-meta__actions">
        <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>取消</Button>
        <Button variant="primary" size="sm" onClick={() => void submit()} disabled={busy}>保存</Button>
      </div>
    </div>
  </Modal>;
}
