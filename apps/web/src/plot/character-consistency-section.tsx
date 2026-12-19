import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Character } from '@storyforge/contracts';
import { parseDocument } from '@storyforge/editor-schema';
import { characterClient as defaultCharacterClient } from '../character/character-client';
import { getTree, getChapter } from '../works/writing-client';
import {
  CHARACTER_CONSISTENCY_RULES,
  CHARACTER_RULE_LABEL,
  runCharacterConsistency,
  type CharacterCheckResult,
  type CharacterConsistencyRule,
  type CharacterFinding
} from './character-consistency';
import {
  addCharacterIgnore,
  ignoreCountByRule,
  isIgnored,
  readCharacterIgnores,
  type CharacterIgnoreRecord
} from './character-consistency-ignore';
import {
  getChapterEditorActions,
  getChapterEditorSnapshot,
  subscribeChapterEditor
} from '../workbench/chapter-editor-bridge';
import './character-consistency.css';

// ───────────────────────────── W2 · 5c 章内角色称呼一致性面板 ─────────────────────────────
// 复用右栏「一致性检查」页面与入口，只新增「角色称呼」规则组（产品方案 §6.2 / §6.6）。
// 只读角色名/别名/状态；检查不改正文，修复动作只预填 5b 或打开角色档案。

export interface CharacterConsistencySectionProps {
  workId: string;
  chapterId: string;
  characterClient?: Pick<typeof defaultCharacterClient, 'listCharacters'>;
  loadTree?: typeof getTree;
  loadChapter?: typeof getChapter;
  onOpenChapter?: ((chapterId: string) => void) | undefined;
  onOpenCharacter?: ((characterId: string) => void) | undefined;
}

type Scope = 'chapter' | 'work';

interface WorkScanState {
  done: number;
  total: number;
}

const CONCURRENCY = 4;

async function loadAllCharacters(
  client: Pick<typeof defaultCharacterClient, 'listCharacters'>,
  workId: string
): Promise<Character[]> {
  const items: Character[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page += 1) {
    const result = await client.listCharacters(workId, { limit: 200, ...(cursor ? { cursor: Number(cursor) } : {}) });
    items.push(...result.items);
    if (!result.next_cursor) break;
    cursor = result.next_cursor;
  }
  return items;
}

function severityLabel(severity: 'P1' | 'P2'): string {
  return severity;
}

export function CharacterConsistencySection({
  workId,
  chapterId,
  characterClient = defaultCharacterClient,
  loadTree = getTree,
  loadChapter = getChapter,
  onOpenChapter,
  onOpenCharacter
}: CharacterConsistencySectionProps) {
  const [rules, setRules] = useState<CharacterConsistencyRule[]>(
    CHARACTER_CONSISTENCY_RULES.filter((rule) => rule.defaultOn).map((rule) => rule.code)
  );
  const [characters, setCharacters] = useState<Character[]>([]);
  const [charactersError, setCharactersError] = useState('');
  const [scope, setScope] = useState<Scope>('chapter');
  const [result, setResult] = useState<CharacterCheckResult | null>(null);
  const [scopeTitle, setScopeTitle] = useState('');
  const [checkedDoc, setCheckedDoc] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<WorkScanState | null>(null);
  const [error, setError] = useState('');
  const [ignores, setIgnores] = useState<CharacterIgnoreRecord[]>(() => readCharacterIgnores(workId));
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [confirmed, setConfirmed] = useState<Set<string>>(() => new Set());
  const cancelRef = useRef(false);

  const snapshot = useSyncExternalStore(subscribeChapterEditor, getChapterEditorSnapshot);
  const currentDoc = snapshot && snapshot.chapterId === chapterId ? snapshot.document : null;
  const actions = getChapterEditorActions();

  useEffect(() => {
    let cancelled = false;
    setCharactersError('');
    loadAllCharacters(characterClient, workId)
      .then((items) => { if (!cancelled) setCharacters(items); })
      .catch((cause) => { if (!cancelled) setCharactersError(cause instanceof Error ? cause.message : '角色列表加载失败'); });
    return () => { cancelled = true; };
  }, [characterClient, workId]);

  useEffect(() => {
    setIgnores(readCharacterIgnores(workId));
  }, [workId]);

  const stale = useMemo(
    () => scope === 'chapter' && result !== null && checkedDoc !== currentDoc,
    [scope, result, checkedDoc, currentDoc]
  );

  function toggleRule(rule: CharacterConsistencyRule): void {
    setRules((prev) => (prev.includes(rule) ? prev.filter((item) => item !== rule) : [...prev, rule]));
  }

  const runChapterCheck = useCallback(async (): Promise<void> => {
    if (!snapshot || snapshot.chapterId !== chapterId) {
      setError('当前章节正文尚未就绪，请稍后再试');
      return;
    }
    setLoading(true);
    setError('');
    setProgress(null);
    try {
      const parsed = parseDocument(snapshot.document);
      const next = runCharacterConsistency(parsed, characters, chapterId, { rules });
      setResult(next);
      setCheckedDoc(snapshot.document);
      setScopeTitle('本章');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '角色称呼检查失败');
    } finally {
      setLoading(false);
    }
  }, [snapshot, chapterId, characters, rules]);

  const runWorkCheck = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError('');
    cancelRef.current = false;
    try {
      const tree = await loadTree(workId);
      const chapters = tree.chapters;
      setProgress({ done: 0, total: chapters.length });
      const chapterFindings: CharacterFinding[] = [];
      let index = 0;
      let done = 0;
      const workers = Array.from({ length: Math.min(CONCURRENCY, chapters.length) }, async () => {
        for (;;) {
          const current = index;
          index += 1;
          if (current >= chapters.length) return;
          if (cancelRef.current) return;
          const chapter = chapters[current]!;
          const detail = await loadChapter(workId, chapter.id);
          const parsed = parseDocument(detail.document);
          const next = runCharacterConsistency(parsed, characters, chapter.id, {
            rules,
            chapterTitle: chapter.title
          });
          chapterFindings.push(...next.findings);
          done += 1;
          setProgress({ done, total: chapters.length });
        }
      });
      await Promise.all(workers);
      const byRule = Object.fromEntries(
        CHARACTER_CONSISTENCY_RULES.map((rule) => [rule.code, chapterFindings.filter((finding) => finding.rule_code === rule.code).length])
      ) as CharacterCheckResult['by_rule'];
      setResult({
        findings: chapterFindings.sort((left, right) => {
          if (left.severity !== right.severity) return left.severity === 'P1' ? -1 : 1;
          if (left.chapter_id !== right.chapter_id) return left.chapter_id.localeCompare(right.chapter_id);
          return left.offset - right.offset;
        }),
        by_rule: byRule,
        total: chapterFindings.length,
        duration_ms: 0
      });
      setCheckedDoc(null);
      setScopeTitle('全书');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '全书检查失败');
    } finally {
      setLoading(false);
      setProgress(null);
    }
  }, [characters, loadChapter, loadTree, rules, workId]);

  function runCheck(): void {
    if (rules.length === 0) {
      setError('至少选择一条角色称呼规则');
      return;
    }
    if (scope === 'chapter') void runChapterCheck();
    else void runWorkCheck();
  }

  function jump(finding: CharacterFinding): void {
    if (finding.chapter_id !== chapterId) {
      onOpenChapter?.(finding.chapter_id);
      return;
    }
    actions?.jumpToParagraphOffset(finding.paragraph_pid, finding.offset, finding.length);
  }

  function prefillReplace(finding: CharacterFinding): void {
    if (!finding.replace) return;
    if (stale) return;
    if (finding.chapter_id !== chapterId) {
      onOpenChapter?.(finding.chapter_id);
      return;
    }
    actions?.openFind(finding.replace.query, finding.replace.replacement);
  }

  function ignore(finding: CharacterFinding): void {
    const record = addCharacterIgnore(workId, finding, reasons[finding.id] ?? '');
    if (!record) {
      setError('忽略前请填写原因');
      return;
    }
    setError('');
    setIgnores(readCharacterIgnores(workId));
  }

  const visibleFindings = useMemo(
    () => (result?.findings ?? []).filter((finding) => !isIgnored(ignores, finding) && !confirmed.has(finding.id)),
    [result, ignores, confirmed]
  );
  const grouped = useMemo(() => {
    const map = new Map<string, CharacterFinding[]>();
    for (const finding of visibleFindings) {
      const key = scope === 'work' ? `${finding.chapter_id}::${finding.chapter_title ?? '未命名章节'}` : finding.rule_code;
      const list = map.get(key) ?? [];
      list.push(finding);
      map.set(key, list);
    }
    return [...map.entries()];
  }, [visibleFindings, scope]);
  const ignoreCounts = useMemo(() => ignoreCountByRule(ignores), [ignores]);

  return (
    <section className="character-consistency" aria-label="角色称呼一致性">
      <header className="character-consistency__head">
        <h3>角色称呼</h3>
        <span className="plot-consistency-severity">P1/P2</span>
      </header>
      <p className="plot-hint">
        只读检查本章人名与称呼；不改正文。角色称呼规则由前端计算，忽略记录保存在本机，待服务端契约补齐后并入现有统计。
      </p>

      <div className="character-consistency__scope" role="group" aria-label="角色称呼检查范围">
        <button type="button" aria-pressed={scope === 'chapter'} onClick={() => setScope('chapter')}>本章</button>
        <button type="button" aria-pressed={scope === 'work'} onClick={() => setScope('work')}>全书</button>
        <button type="button" onClick={runCheck} disabled={loading}>
          {loading ? '检查中…' : scope === 'chapter' ? '检查本章' : '检查全书'}
        </button>
        {loading && scope === 'work' ? (
          <button type="button" onClick={() => { cancelRef.current = true; }}>取消</button>
        ) : null}
      </div>

      {progress ? <p className="plot-hint" role="status">已检查 {progress.done}/{progress.total} 章</p> : null}
      {characters.length > 0 ? <p className="plot-hint" role="status">角色库：{characters.length} 个</p> : null}
      {charactersError ? <p className="plot-error" role="alert">{charactersError}</p> : null}
      {error ? <p className="plot-error" role="alert">{error}</p> : null}

      <fieldset className="plot-consistency-rules" aria-label="角色称呼规则">
        <legend>角色称呼规则</legend>
        {CHARACTER_CONSISTENCY_RULES.map((rule) => (
          <label key={rule.code}>
            <input type="checkbox" checked={rules.includes(rule.code)} onChange={() => toggleRule(rule.code)} />
            {rule.label}
            <span className="character-consistency__severity">{rule.severity}</span>
          </label>
        ))}
      </fieldset>

      {stale ? (
        <p className="plot-error" role="status">正文已变化，结果可能已过期，请重新检查；跳转仍可用，修复动作已禁用。</p>
      ) : null}

      {result ? (
        <div className="plot-consistency-summary" aria-label="角色称呼检查汇总">
          <p>检查完成：{result.total} 条问题{scopeTitle ? ` · ${scopeTitle}` : ''}</p>
          <ul>
            {CHARACTER_CONSISTENCY_RULES.map((rule) => (
              <li key={rule.code}>{rule.label}：{result.by_rule[rule.code]}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {result && visibleFindings.length === 0 ? <p className="plot-hint">本次检查没有命中角色称呼问题。</p> : null}

      {grouped.map(([key, items]) => (
        <section key={key} aria-label={scope === 'work' ? items[0]?.chapter_title ?? key : CHARACTER_RULE_LABEL[items[0]!.rule_code]}>
          <h4>
            {scope === 'work' ? items[0]?.chapter_title ?? key : CHARACTER_RULE_LABEL[items[0]!.rule_code]}
            （{items.length}）
          </h4>
          <ul className="character-consistency__findings">
            {items.map((finding) => (
              <li key={finding.id} data-severity={finding.severity}>
                <p className="character-consistency__badges">
                  <span>{CHARACTER_RULE_LABEL[finding.rule_code]}</span>
                  <span>{severityLabel(finding.severity)}</span>
                  {finding.chapter_title && scope === 'chapter' ? <span>{finding.chapter_title}</span> : null}
                </p>
                <p className="character-consistency__excerpt">
                  {finding.prefix_ellipsis ? '…' : ''}{finding.before}
                  <mark>{finding.match}</mark>
                  {finding.after}{finding.suffix_ellipsis ? '…' : ''}
                </p>
                <p>{finding.message}</p>
                <p className="plot-hint">{finding.suggestion}</p>
                <div className="plot-consistency-actions">
                  <button type="button" onClick={() => jump(finding)}>跳转</button>
                  {finding.replace ? (
                    <button type="button" onClick={() => prefillReplace(finding)} disabled={stale}>
                      统一为规范名
                    </button>
                  ) : null}
                  {finding.character_id ? (
                    <button type="button" onClick={() => onOpenCharacter?.(finding.character_id!)}>查看角色档案</button>
                  ) : null}
                  {finding.candidates?.map((candidate) => (
                    <button key={candidate.id} type="button" onClick={() => onOpenCharacter?.(candidate.id)}>
                      候选：{candidate.name}
                    </button>
                  ))}
                  <input
                    aria-label={`忽略原因 ${finding.message}`}
                    placeholder="忽略原因（必填）"
                    value={reasons[finding.id] ?? ''}
                    maxLength={200}
                    onChange={(event) => setReasons((prev) => ({ ...prev, [finding.id]: event.target.value }))}
                  />
                  <button type="button" onClick={() => ignore(finding)}>忽略</button>
                  <button type="button" onClick={() => setConfirmed((prev) => new Set(prev).add(finding.id))}>标记已确认</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}

      {Object.keys(ignoreCounts).length > 0 ? (
        <section aria-label="角色称呼忽略统计">
          <h4>本地忽略统计</h4>
          <ul className="plot-consistency-stats">
            {Object.entries(ignoreCounts).map(([rule, count]) => (
              <li key={rule}>{CHARACTER_RULE_LABEL[rule as CharacterConsistencyRule] ?? rule}：{count} 次</li>
            ))}
          </ul>
        </section>
      ) : null}
    </section>
  );
}
