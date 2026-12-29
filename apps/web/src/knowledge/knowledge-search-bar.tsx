import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '@storyforge/ui';
import type { KnowledgeScope } from '@storyforge/contracts';
import { knowledgeClient } from './knowledge-client';
import {
  createKnowledgeTagLookup,
  resolveKnowledgeQuery,
  type KnowledgeTagSearchFn,
  type ResolvedKnowledgeQuery
} from './knowledge-query';
import {
  addRecentSearch,
  clearRecentSearches,
  readRecentSearches,
  type RecentSearchStorage
} from './knowledge-recent-searches';
import './knowledge-search-bar.css';

interface Props {
  /** 初始关键词（库切换保留搜索词时由上层传入） */
  initialValue?: string;
  /** 防抖延迟（ms），默认 300 */
  debounceMs?: number;
  /** 检索回调：已解析前缀并把标签名换成 id */
  onSearch: (query: ResolvedKnowledgeQuery) => void;
  disabled?: boolean;
  /** 标签解析所属库，默认全局库 */
  scope?: KnowledgeScope;
  workId?: string;
  /** 标签检索实现（默认 knowledgeClient.searchTags），便于测试注入 */
  searchTags?: KnowledgeTagSearchFn;
  /** 最近搜索的本机存储（默认 localStorage），便于测试注入 */
  storage?: RecentSearchStorage;
  inputId?: string;
  label?: string;
  placeholder?: string;
  inputClassName?: string;
}

const EMPTY_QUERY: ResolvedKnowledgeQuery = { keyword: '', types: [], tagIds: [], parsed: false };

/**
 * 检索栏（M3c-3 T30 / 规划 T1.1-T1.3）：
 * - 关键词输入 + 清空 + 防抖触发检索；
 * - 支持 `tag:标签名` / `type:类型` 前缀（D-2=B：前端解析，标签名经 searchTags 换 id，结果缓存）；
 *   解析失败整串回落关键词，不报错；
 * - 最近搜索本机持久化（上限 10 条、去重、可清空），输入聚焦且为空时展示。
 */
export function KnowledgeSearchBar({
  initialValue = '',
  debounceMs = 300,
  onSearch,
  disabled,
  scope = 'global',
  workId,
  searchTags,
  storage,
  inputId = 'knowledge-search-input',
  label = '搜索素材',
  placeholder = '搜索标题、标签、内容…',
  inputClassName
}: Props) {
  const [value, setValue] = useState(initialValue);
  const [focused, setFocused] = useState(false);
  const [recents, setRecents] = useState<string[]>(() => readRecentSearches(storage));
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seqRef = useRef(0);
  const onSearchRef = useRef(onSearch);
  onSearchRef.current = onSearch;
  /** 最近一次回传给上层的结果关键词：用于区分「自己发出的」与「上层重置」 */
  const emittedRef = useRef(initialValue);

  const lookup = useMemo(
    () =>
      createKnowledgeTagLookup({
        scope,
        ...(workId !== undefined ? { workId } : {}),
        // 缺省走真实标签检索（未注入 searchTags 时不再静默回落关键词，修复 tag: 前缀在生产不生效）
        searchTags: searchTags ?? ((query) => knowledgeClient.searchTags(query))
      }),
    [scope, workId, searchTags]
  );

  // 上层重置（如库切换 / URL 还原）时同步输入值；自己检索后的回写不覆盖原文（保留前缀）
  useEffect(() => {
    if (initialValue === emittedRef.current) return;
    emittedRef.current = initialValue;
    setValue(initialValue);
  }, [initialValue]);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    []
  );

  const emit = useCallback((query: ResolvedKnowledgeQuery) => {
    emittedRef.current = query.keyword;
    onSearchRef.current(query);
  }, []);

  const runSearch = useCallback(
    (next: string) => {
      const seq = ++seqRef.current;
      void resolveKnowledgeQuery(next, { lookupTag: lookup }).then((query) => {
        if (seq !== seqRef.current) return;
        emit(query);
        if (next.trim().length > 0) setRecents(addRecentSearch(next, storage));
      });
    },
    [lookup, storage, emit]
  );

  const stopTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const handleChange = (next: string) => {
    setValue(next);
    stopTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      runSearch(next);
    }, debounceMs);
  };

  const handleClear = () => {
    stopTimer();
    seqRef.current += 1;
    setValue('');
    emit(EMPTY_QUERY);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    stopTimer();
    runSearch(value);
  };

  const handlePickRecent = (item: string) => {
    setValue(item);
    stopTimer();
    runSearch(item);
  };

  const handleClearRecents = () => {
    clearRecentSearches(storage);
    setRecents([]);
  };

  const showRecents = focused && value.trim().length === 0 && recents.length > 0;

  return (
    <div className="knowledge-search-bar">
      <label className="visually-hidden" htmlFor={inputId}>{label}</label>
      <input
        id={inputId}
        type="search"
        className={inputClassName}
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        onChange={(e) => handleChange(e.target.value)}
        onKeyDown={handleKeyDown}
        onFocus={() => {
          setFocused(true);
          setRecents(readRecentSearches(storage));
        }}
        onBlur={() => setFocused(false)}
      />
      {value && (
        <Button variant="ghost" size="sm" className="knowledge-search-clear" onClick={handleClear} disabled={disabled}>
          清空
        </Button>
      )}
      {showRecents && (
        // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- onMouseDown preventDefault 维持输入框焦点（下拉浮层惯例），非交互语义
        <div
          className="knowledge-search-bar__recent"
          role="group"
          aria-label="最近搜索"
          // 阻止按下时输入框失焦，保证「清空历史 / 选中一条」点击可用
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="knowledge-search-bar__recent-head">
            <span>最近搜索</span>
            <button type="button" className="knowledge-search-bar__recent-clear" onClick={handleClearRecents}>
              清空历史
            </button>
          </div>
          <ul className="knowledge-search-bar__recent-list">
            {recents.map((item) => (
              <li key={item}>
                <button
                  type="button"
                  className="knowledge-search-bar__recent-item"
                  title={item}
                  onClick={() => handlePickRecent(item)}
                >
                  {item}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
