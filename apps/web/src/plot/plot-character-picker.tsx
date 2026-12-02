import { useEffect, useRef, useState, type JSX } from 'react';
import type { DerivationCharacterRef } from '@storyforge/contracts';
import { characterClient } from '../character/character-client';
import { plotClient, type PlotClient, type PlotRosterSuggestion } from './plot-client';
import { plotErrorMessage } from './plot-state';

/** 单次建议与引用上限（02-技术方案 §6.3 / §5.6） */
export const MAX_ROSTER_REFS = 6;

export interface RosterSearchItem {
  id: string;
  name: string;
  status?: 'active' | 'archived' | 'merged';
}

/** 搜索添加的角色来源：默认复用角色版图列表接口，测试可注入 */
export type CharacterSearchSource = (workId: string, keyword: string) => Promise<RosterSearchItem[]>;

interface Props {
  workId: string;
  nodeId: string;
  value: DerivationCharacterRef[];
  onChange(next: DerivationCharacterRef[]): void;
  client?: Pick<PlotClient, 'suggestDerivationCharacters'>;
  searchCharacters?: CharacterSearchSource;
  disabled?: boolean;
}

const defaultSearchCharacters: CharacterSearchSource = async (workId, keyword) => {
  const result = await characterClient.listCharacters(workId, {
    ...(keyword ? { keyword } : {}),
    limit: 20
  });
  return result.items.map((item) => ({ id: item.id, name: item.name, status: item.status }));
};

function toRef(suggestion: PlotRosterSuggestion): DerivationCharacterRef {
  return { character_id: suggestion.character_id, name: suggestion.name, source: 'roster' };
}

/**
 * 角色选择器（02-技术方案 §6.3）：
 * 节点归属/一跳角色自动带入为 chips，可逐个移除；支持搜索添加角色版图角色；
 * 上限 6 人，超出后禁用添加并说明；归档角色不自动带入（仅显式搜索时可添加并标注）。
 */
export function PlotCharacterPicker({
  workId,
  nodeId,
  value,
  onChange,
  client = plotClient,
  searchCharacters = defaultSearchCharacters,
  disabled = false
}: Props): JSX.Element {
  const [suggestions, setSuggestions] = useState<PlotRosterSuggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [keyword, setKeyword] = useState('');
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  const [results, setResults] = useState<RosterSearchItem[]>([]);
  const [searchError, setSearchError] = useState('');
  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  // 记录已自动带入的节点：同节点内不覆盖用户增删，切换节点时按新节点重新带入
  const appliedNodeRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    setSuggestions([]);
    client
      .suggestDerivationCharacters(workId, nodeId, MAX_ROSTER_REFS)
      .then((result) => {
        if (cancelled) return;
        setSuggestions(result.characters);
        const switchedNode = appliedNodeRef.current !== null && appliedNodeRef.current !== nodeId;
        // 切换节点按新节点重新带入；同一节点内仅在引用为空时补齐，避免覆盖用户增删
        if (switchedNode || valueRef.current.length === 0) {
          onChangeRef.current(result.characters.map(toRef));
        }
        appliedNodeRef.current = nodeId;
      })
      .catch((cause: unknown) => {
        if (!cancelled) setLoadError(plotErrorMessage(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [client, workId, nodeId]);

  const suggestionById = new Map(suggestions.map((item) => [item.character_id, item]));
  const atLimit = value.length >= MAX_ROSTER_REFS;

  function remove(characterId: string): void {
    onChange(value.filter((ref) => ref.character_id !== characterId));
  }

  function add(item: RosterSearchItem): void {
    if (atLimit) return;
    if (value.some((ref) => ref.character_id === item.id)) return;
    onChange([...value, { character_id: item.id, name: item.name, source: 'roster' }]);
  }

  async function submitSearch(): Promise<void> {
    const term = keyword.trim();
    if (!term) {
      setSearched(false);
      setResults([]);
      setSearchError('请输入角色名称');
      return;
    }
    setSearching(true);
    setSearchError('');
    setSearched(true);
    try {
      setResults(await searchCharacters(workId, term));
    } catch (cause) {
      setResults([]);
      setSearchError(plotErrorMessage(cause));
    } finally {
      setSearching(false);
    }
  }

  return (
    <section className="plot-character-picker" aria-label="角色选择器">
      <p className="plot-hint" role="status">已带入 {value.length} 人，上限 {MAX_ROSTER_REFS}</p>

      {loading ? <p className="plot-hint" role="status">正在读取建议角色…</p> : null}
      {loadError ? <p className="plot-error" role="alert">{loadError}</p> : null}
      {!loading && !loadError && suggestions.length === 0 && value.length === 0 ? (
        <p className="plot-hint">该节点暂无归属或关联角色，可搜索添加或文本录入。</p>
      ) : null}

      {value.length > 0 ? (
        <ul className="plot-character-chips" aria-label="已带入角色">
          {value.map((ref) => {
            const meta = suggestionById.get(ref.character_id);
            return (
              <li key={ref.character_id} className="plot-character-chip">
                <span className="plot-character-chip-name">{ref.name}</span>
                <span className="plot-link-type">
                  {meta?.relation_label ?? (meta ? '归属角色' : '角色版图')}
                </span>
                {meta?.is_exclusive ? <span className="plot-link-type">专属</span> : null}
                {meta?.status === 'archived' ? <span className="plot-link-type">归档</span> : null}
                <span className="plot-character-source">来源：角色版图</span>
                <button
                  type="button"
                  aria-label={`移除 ${ref.name}`}
                  disabled={disabled}
                  onClick={() => remove(ref.character_id)}
                >
                  移除
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      {atLimit ? (
        <p className="plot-hint" role="status">已达 {MAX_ROSTER_REFS} 人上限，移除后再添加。</p>
      ) : null}

      {/* 外层推衍表单已占用 form 元素，这里用 div，避免嵌套 form */}
      <div className="plot-character-search">
        <input
          aria-label="搜索角色"
          value={keyword}
          maxLength={60}
          placeholder="搜索角色版图"
          onChange={(event) => setKeyword(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            void submitSearch();
          }}
        />
        <button type="button" disabled={disabled || searching} onClick={() => void submitSearch()}>搜索</button>
      </div>

      {searching ? <p className="plot-hint" role="status">正在搜索…</p> : null}
      {searchError ? <p className="plot-error" role="alert">{searchError}</p> : null}

      {searched && !searching && results.length > 0 ? (
        <ul className="plot-character-results" aria-label="搜索结果">
          {results.map((item) => {
            const selected = value.some((ref) => ref.character_id === item.id);
            return (
              <li key={item.id}>
                <span>{item.name}</span>
                {item.status === 'archived' ? <span className="plot-link-type">归档</span> : null}
                <button
                  type="button"
                  disabled={disabled || selected || atLimit}
                  title={atLimit && !selected ? `已达 ${MAX_ROSTER_REFS} 人上限` : undefined}
                  onClick={() => add(item)}
                >
                  {selected ? '已添加' : atLimit ? '已达上限' : '添加'}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}

      {searched && !searching && results.length === 0 && !searchError ? (
        <p className="plot-hint">没有匹配角色</p>
      ) : null}
    </section>
  );
}
