import { useEffect, useMemo, useState } from 'react';
import type { ChapterSearchResponse, TreeResponse } from '@storyforge/contracts';
import { searchChapters } from '../works/writing-client';
import {
  clearRecentChapters,
  findJumpTarget,
  pushRecentChapter,
  readRecentChapters
} from './chapter-navigation-model';
import './chapter-navigation.css';

interface Props {
  tree: TreeResponse;
  /** 输入关键词时通知父层做本地标题过滤 */
  onFilterChange(keyword: string): void;
  onOpenChapter(chapterId: string, paragraphPid?: string): void;
  /** 服务端正文检索开关（CHAPTER_NAV_SEARCH）；关闭时只做本地标题过滤 */
  serverSearchEnabled: boolean;
  /** 测试注入 */
  search?: typeof searchChapters;
}

const NAV_GROUP_PAGE = 10;

export function ChapterSearchBox({ tree, onFilterChange, onOpenChapter, serverSearchEnabled, search = searchChapters }: Props) {
  const [keyword, setKeyword] = useState('');
  const [serverResult, setServerResult] = useState<ChapterSearchResponse | undefined>(undefined);
  const [contentExpanded, setContentExpanded] = useState(false);
  const [titleExpanded, setTitleExpanded] = useState(false);
  const [recent, setRecent] = useState<string[]>(() => readRecentChapters());

  useEffect(() => {
    onFilterChange(keyword);
  }, [keyword, onFilterChange]);

  useEffect(() => {
    if (!serverSearchEnabled || keyword.trim() === '') {
      setServerResult(undefined);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      search(tree.work.id, keyword.trim()).then((result) => {
        if (!cancelled) setServerResult(result);
      }).catch(() => {
        if (!cancelled) setServerResult(undefined);
      });
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [keyword, serverSearchEnabled, search, tree.work.id]);

  const chapterTitle = useMemo(() => {
    const map = new Map<string, string>();
    for (const chapter of tree.chapters) map.set(chapter.id, chapter.title);
    return map;
  }, [tree.chapters]);

  function open(chapterId: string, paragraphPid?: string): void {
    setRecent(pushRecentChapter(chapterId));
    if (paragraphPid) onOpenChapter(chapterId, paragraphPid);
    else onOpenChapter(chapterId);
  }

  const titleMatches = serverResult?.title_matches ?? [];
  const contentMatches = serverResult?.content_matches ?? [];
  const visibleTitles = titleExpanded ? titleMatches : titleMatches.slice(0, NAV_GROUP_PAGE);
  const visibleContents = contentExpanded ? contentMatches : contentMatches.slice(0, NAV_GROUP_PAGE);

  return <div className="chapter-search" data-chapter-search>
    <div className="chapter-search__row">
      <input
        type="search"
        className="chapter-search__input"
        aria-label="搜索章节标题或正文"
        placeholder="搜索标题 / 正文（Ctrl+G 跳章）"
        value={keyword}
        onChange={(event) => setKeyword(event.target.value)}
      />
      {keyword && <button type="button" className="chapter-search__clear" onClick={() => setKeyword('')}>清除</button>}
    </div>
    {serverResult && (titleMatches.length > 0 || contentMatches.length > 0) && (
      <div className="chapter-search__results" role="region" aria-label="搜索结果">
        {titleMatches.length > 0 && (
          <section className="chapter-search__group" aria-label="章节标题命中">
            <h3>章节标题 · {titleMatches.length}</h3>
            <ul>
              {visibleTitles.map((match) => (
                <li key={match.chapter_id}>
                  <button type="button" onClick={() => open(match.chapter_id)}>{match.title}</button>
                </li>
              ))}
            </ul>
            {titleMatches.length > NAV_GROUP_PAGE && (
              <button type="button" className="chapter-search__more" onClick={() => setTitleExpanded((value) => !value)}>
                {titleExpanded ? '收起' : `展开全部 ${titleMatches.length} 条`}
              </button>
            )}
          </section>
        )}
        {contentMatches.length > 0 && (
          <section className="chapter-search__group" aria-label="正文命中">
            <h3>正文命中 · {contentMatches.length}</h3>
            <ul>
              {visibleContents.map((match) => (
                <li key={`${match.chapter_id}-${match.paragraph_pid}-${match.offset}`}>
                  <button type="button" onClick={() => open(match.chapter_id, match.paragraph_pid)}>
                    <strong>{match.title}</strong>
                    <span>{match.snippet}</span>
                  </button>
                </li>
              ))}
            </ul>
            {contentMatches.length > NAV_GROUP_PAGE && (
              <button type="button" className="chapter-search__more" onClick={() => setContentExpanded((value) => !value)}>
                {contentExpanded ? '收起' : `展开全部 ${contentMatches.length} 条`}
              </button>
            )}
          </section>
        )}
      </div>
    )}
    {serverResult && titleMatches.length === 0 && contentMatches.length === 0 && (
      <p className="chapter-search__empty" role="status">没有匹配的章节</p>
    )}
    {recent.length > 0 && (
      <div className="chapter-search__recent">
        <span>最近访问</span>
        {recent.map((chapterId) => (
          <button
            type="button"
            key={chapterId}
            onClick={() => { if (chapterTitle.has(chapterId)) open(chapterId); }}
            disabled={!chapterTitle.has(chapterId)}
            title={chapterTitle.get(chapterId) ?? '章节已不存在'}
          >
            {chapterTitle.get(chapterId) ?? '已删除'}
          </button>
        ))}
        <button type="button" className="chapter-search__clear" onClick={() => { clearRecentChapters(); setRecent([]); }}>
          清空
        </button>
      </div>
    )}
    {/* Ctrl+G 跳章：输入序号或标题；结果交给同一 onOpenChapter */}
    <JumpButton tree={tree} onJump={(chapterId) => open(chapterId)} />
  </div>;
}

function JumpButton({ tree, onJump }: { tree: TreeResponse; onJump(chapterId: string): void }) {
  return <button
    type="button"
    className="chapter-search__jump"
    onClick={() => {
      const input = window.prompt('跳转章节：输入序号或标题（Ctrl+G）');
      if (!input) return;
      const target = findJumpTarget(tree, input);
      if (!target) {
        window.alert('没有找到匹配的章节');
        return;
      }
      onJump(target);
    }}
  >跳章</button>;
}
