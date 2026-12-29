import { useMemo, useState } from 'react';
import type { SaveChangeRequest } from '@storyforge/contracts';
import { getChapter, saveChange } from '../../works/writing-client';
import { DEFAULT_FIND_OPTIONS, hasCjk, type FindOptions } from '../../editor/find/find-model';
import {
  buildChapterReplacement,
  WORK_REPLACE_MAX_CHAPTERS,
  type ChapterReplacement
} from './work-replace-model';
import './work-replace.css';

// ───────────────────────────── W4 · 6g 作品级替换弹窗 ─────────────────────────────
// 预览零写入；执行按章 saveChange 独立事务；失败不回滚成功章；不提供跨章撤销。
// 当前打开的章节默认禁用，避免与页签写入日志/租约冲突。

export interface WorkReplaceChapterRef {
  id: string;
  title: string;
  version: number;
}

export interface WorkReplaceDialogProps {
  workId: string;
  workTitle: string;
  chapters: readonly WorkReplaceChapterRef[];
  activeChapterId: string;
  clientId: string;
  client?: {
    getChapter: typeof getChapter;
    saveChange: typeof saveChange;
  };
  onClose(): void;
  onApplied(): void;
  onNotify?(message: string): void;
}

type Phase = 'form' | 'scanning' | 'preview' | 'applying' | 'done';

interface ChapterFailure {
  chapterId: string;
  title: string;
  reason: string;
}

export function WorkReplaceDialog(props: WorkReplaceDialogProps) {
  const {
    workId, workTitle, chapters, activeChapterId, clientId,
    client = { getChapter, saveChange },
    onClose, onApplied, onNotify
  } = props;
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [options, setOptions] = useState<FindOptions>(DEFAULT_FIND_OPTIONS);
  const [phase, setPhase] = useState<Phase>('form');
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [previews, setPreviews] = useState<ChapterReplacement[]>([]);
  const [scanErrors, setScanErrors] = useState<ChapterFailure[]>([]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [reviewed, setReviewed] = useState(false);
  const [failures, setFailures] = useState<ChapterFailure[]>([]);
  const [successes, setSuccesses] = useState(0);
  const [error, setError] = useState('');
  const [applying, setApplying] = useState(false);

  const blockedReason = (chapterId: string): string | undefined => (
    chapterId === activeChapterId ? '当前打开的章节请先切走再替换' : undefined
  );
  const selectable = useMemo(
    () => previews.filter((chapter) => !blockedReason(chapter.chapterId)),
    [previews, activeChapterId]
  );
  const selectedChapters = useMemo(
    () => selectable.filter((chapter) => selected.has(chapter.chapterId)),
    [selectable, selected]
  );
  const selectedMatches = useMemo(
    () => selectedChapters.reduce((sum, chapter) => sum + chapter.matches.length, 0),
    [selectedChapters]
  );
  const totalMatches = useMemo(
    () => previews.reduce((sum, chapter) => sum + chapter.matches.length, 0),
    [previews]
  );

  function invalidate(): void {
    setPreviews([]);
    setSelected(new Set());
    setReviewed(false);
    setFailures([]);
    setSuccesses(0);
    setPhase('form');
  }

  async function scan(): Promise<void> {
    setError('');
    if (!query) { setError('请输入查找内容'); return; }
    if (chapters.length > WORK_REPLACE_MAX_CHAPTERS) {
      setError(`作品共 ${chapters.length} 章，超过单次上限 ${WORK_REPLACE_MAX_CHAPTERS} 章，请分批处理`);
      return;
    }
    setPhase('scanning');
    setProgress({ done: 0, total: chapters.length });
    const found: ChapterReplacement[] = [];
    const errors: ChapterFailure[] = [];
    let index = 0;
    let done = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const current = index;
        index += 1;
        if (current >= chapters.length) return;
        const chapter = chapters[current]!;
        try {
          const detail = await client.getChapter(workId, chapter.id);
          const result = buildChapterReplacement({
            chapterId: chapter.id,
            title: detail.title,
            version: detail.version,
            document: detail.document,
            query,
            options,
            replacement
          });
          if (result) found.push(result);
        } catch (cause) {
          errors.push({
            chapterId: chapter.id,
            title: chapter.title,
            reason: cause instanceof Error ? cause.message : '读取失败'
          });
        }
        done += 1;
        setProgress({ done, total: chapters.length });
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, chapters.length) }, worker));
    found.sort((left, right) => left.title.localeCompare(right.title));
    setPreviews(found);
    setScanErrors(errors);
    setSelected(new Set());
    setReviewed(false);
    setFailures([]);
    setSuccesses(0);
    setPhase('preview');
    if (found.length === 0) setError('全书没有命中');
  }

  async function execute(targets: readonly ChapterReplacement[]): Promise<void> {
    if (targets.length === 0) return;
    setApplying(true);
    setPhase('applying');
    setProgress({ done: 0, total: targets.length });
    const nextFailures: ChapterFailure[] = [];
    let succeeded = 0;
    let done = 0;
    for (const target of targets) {
      try {
        const latest = await client.getChapter(workId, target.chapterId);
        if (latest.version !== target.version) {
          nextFailures.push({ chapterId: target.chapterId, title: target.title, reason: '预览后章节已修改，已跳过，请重新预览' });
          done += 1;
          setProgress({ done, total: targets.length });
          continue;
        }
        const rebuilt = buildChapterReplacement({
          chapterId: target.chapterId,
          title: latest.title,
          version: latest.version,
          document: latest.document,
          query,
          options,
          replacement
        });
        if (!rebuilt || rebuilt.matches.length !== target.matches.length) {
          nextFailures.push({ chapterId: target.chapterId, title: target.title, reason: '正文已变化，请重新预览' });
          done += 1;
          setProgress({ done, total: targets.length });
          continue;
        }
        const payload: SaveChangeRequest = {
          change_id: crypto.randomUUID(),
          client_id: clientId,
          sequence: 1,
          base_version: latest.version,
          operations: rebuilt.operations
        };
        await client.saveChange(workId, target.chapterId, payload);
        succeeded += 1;
      } catch (cause) {
        nextFailures.push({
          chapterId: target.chapterId,
          title: target.title,
          reason: cause instanceof Error ? cause.message : '保存失败'
        });
      }
      done += 1;
      setProgress({ done, total: targets.length });
    }
    setApplying(false);
    setSuccesses((previous) => previous + succeeded);
    setFailures(nextFailures);
    setPhase('done');
    if (succeeded > 0) {
      const failedIds = new Set(nextFailures.map((failure) => failure.chapterId));
      const appliedIds = new Set(targets.map((target) => target.chapterId));
      setPreviews((previous) => previous.filter((chapter) => !appliedIds.has(chapter.chapterId) || failedIds.has(chapter.chapterId)));
      onApplied();
    }
    onNotify?.(`替换完成：成功 ${succeeded} 章，失败 ${nextFailures.length} 章`);
  }

  function toggleChapter(chapterId: string): void {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(chapterId)) next.delete(chapterId);
      else next.add(chapterId);
      return next;
    });
    setReviewed(false);
  }

  const canApply = !applying
    && selectedChapters.length > 0
    && reviewed;

  return (
    <div className="work-replace-backdrop" role="presentation" onClick={(event) => { if (event.target === event.currentTarget && !applying) onClose(); }}>
      <div className="work-replace" role="dialog" aria-modal="true" aria-label="全书替换">
        <header className="work-replace__head">
          <h2>全书替换 · {workTitle}</h2>
          <button type="button" onClick={onClose} disabled={applying} aria-label="关闭全书替换">✕</button>
        </header>

        <div className="work-replace__form">
          <label>
            <span>查找</span>
            <input value={query} onChange={(event) => { setQuery(event.target.value); invalidate(); }} placeholder="全书查找内容" aria-label="全书查找内容" />
          </label>
          <label>
            <span>替换为</span>
            <input value={replacement} onChange={(event) => { setReplacement(event.target.value); invalidate(); }} placeholder="替换文本（按字面量处理）" aria-label="全书替换内容" />
          </label>
          <div className="work-replace__options" role="group" aria-label="全书查找选项">
            <label><input type="checkbox" checked={options.caseSensitive} onChange={(event) => { setOptions({ ...options, caseSensitive: event.target.checked }); invalidate(); }} />区分大小写</label>
            <label title={hasCjk(query) ? '中文不适用全词匹配' : '仅对拉丁字母/数字生效'}>
              <input type="checkbox" checked={options.wholeWord} disabled={hasCjk(query)} onChange={(event) => { setOptions({ ...options, wholeWord: event.target.checked }); invalidate(); }} />全词匹配
            </label>
            <label><input type="checkbox" checked={options.regex} onChange={(event) => { setOptions({ ...options, regex: event.target.checked }); invalidate(); }} />正则查找</label>
          </div>
          <div className="work-replace__form-actions">
            <button type="button" onClick={() => void scan()} disabled={phase === 'scanning' || applying}>查找全书</button>
            {phase === 'scanning' ? <span role="status">已检查 {progress.done}/{progress.total} 章</span> : null}
          </div>
        </div>

        {error ? <p className="work-replace__error" role="alert">{error}</p> : null}

        {previews.length > 0 ? (
          <div className="work-replace__summary">
            <p>共 {totalMatches} 处 · 影响 {previews.length} 章</p>
            {scanErrors.length > 0 ? <p className="work-replace__error">有 {scanErrors.length} 章读取失败，未包含在预览中。</p> : null}
            <ul className="work-replace__chapters">
              {previews.map((chapter) => {
                const blocked = blockedReason(chapter.chapterId);
                return (
                  <li key={chapter.chapterId}>
                    <label className="work-replace__chapter-head">
                      <input type="checkbox" checked={selected.has(chapter.chapterId)} disabled={Boolean(blocked) || applying} onChange={() => toggleChapter(chapter.chapterId)} />
                      <strong>{chapter.title}</strong>
                      <span>{chapter.matches.length} 处</span>
                      {blocked ? <em>{blocked}</em> : null}
                    </label>
                    <ul className="work-replace__snippets">
                      {chapter.snippets.map((snippet, index) => (
                        <li key={`${chapter.chapterId}-${index}`}>
                          {snippet.prefixEllipsis ? '…' : ''}{snippet.before}
                          <mark>{snippet.match}</mark>
                          {snippet.after}{snippet.suffixEllipsis ? '…' : ''}
                        </li>
                      ))}
                      {chapter.matches.length > chapter.snippets.length ? <li>还有 {chapter.matches.length - chapter.snippets.length} 处</li> : null}
                    </ul>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}

        {phase === 'applying' ? <p role="status">正在替换 {progress.done}/{progress.total} 章…</p> : null}

        {phase === 'done' ? (
          <div className="work-replace__result" role="status">
            <p>成功 {successes} 章 · 失败 {failures.length} 章</p>
            {failures.length > 0 ? (
              <>
                <ul>
                  {failures.map((failure) => <li key={failure.chapterId}>{failure.title}：{failure.reason}</li>)}
                </ul>
                <button type="button" onClick={() => void execute(selectable.filter((chapter) => failures.some((failure) => failure.chapterId === chapter.chapterId)))}>重试失败章</button>
              </>
            ) : null}
            <p className="work-replace__hint">不提供全书一键撤销；如需回退，请逐章使用版本历史。</p>
          </div>
        ) : null}

        <footer className="work-replace__footer">
          <label>
            <input type="checkbox" checked={reviewed} disabled={selectedChapters.length === 0 || applying} onChange={(event) => setReviewed(event.target.checked)} />
            我已核对预览
          </label>
          <button type="button" onClick={() => void execute(selectedChapters)} disabled={!canApply}>
            替换所选 {selectedChapters.length} 章 · {selectedMatches} 处
          </button>
          <button type="button" onClick={onClose} disabled={applying}>取消</button>
        </footer>
      </div>
    </div>
  );
}
