import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Character, ConsistencyIgnore } from '@storyforge/contracts';
import { parseDocument } from '@storyforge/editor-schema';
import { characterClient as defaultCharacterClient } from '../character/character-client';
import { getTree, getChapter } from '../works/writing-client';
import { consistencyClient as defaultConsistencyClient, type ConsistencyClient } from './consistency-client';
import {
  CHARACTER_CONSISTENCY_RULES,
  CHARACTER_RULE_LABEL,
  characterIgnoreKey,
  countCharacterFindings,
  enrichFindingsWithDocument,
  mapServerFindings,
  runCharacterConsistency,
  type CharacterCheckResult,
  type CharacterConsistencyRule,
  type CharacterFinding,
  type CharacterFindingSource
} from './character-consistency';
import {
  addCharacterIgnore,
  ignoreCountByRule,
  isIgnored,
  readCharacterIgnores,
  removeCharacterIgnore,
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
// 数据来源（W1–W4 缺口 #1–#3 收尾）：
//   - 主路径：服务端一致性中心（POST .../consistency/check，显式传四条角色规则），
//     结果带 paragraph_pid / offset / length 与稳定 fingerprint，忽略走 PUT/DELETE .../ignores；
//   - 兜底：服务端角色规则未开启（PLOT_CONSISTENCY_CHARACTER_RULES=off）或请求失败时，
//     降级为本机纯函数检查，UI 明确标注「本地兜底」，忽略仅存本机。
// 只读角色名/别名/状态；检查不改正文，修复动作只预填 5b 或打开角色档案。

export interface CharacterConsistencySectionProps {
  workId: string;
  chapterId: string;
  characterClient?: Pick<typeof defaultCharacterClient, 'listCharacters'>;
  /** 一致性中心客户端（测试可注入；缺省走真实端点） */
  consistencyClient?: Pick<ConsistencyClient, 'check' | 'listIgnores' | 'putIgnore' | 'deleteIgnore'>;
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

interface CheckSummary {
  total: number;
  by_rule: CharacterCheckResult['by_rule'];
  duration_ms: number;
  source: CharacterFindingSource;
  fallback_reason?: string;
  run_id?: string;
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

function summaryOf(findings: readonly CharacterFinding[], durationMs: number, source: CharacterFindingSource): CheckSummary {
  return {
    total: findings.length,
    by_rule: countCharacterFindings(findings),
    duration_ms: durationMs,
    source
  };
}

export function CharacterConsistencySection({
  workId,
  chapterId,
  characterClient = defaultCharacterClient,
  consistencyClient = defaultConsistencyClient,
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
  const [findings, setFindings] = useState<CharacterFinding[]>([]);
  const [summary, setSummary] = useState<CheckSummary | null>(null);
  const [scopeTitle, setScopeTitle] = useState('');
  const [checkedDoc, setCheckedDoc] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState<WorkScanState | null>(null);
  const [error, setError] = useState('');
  const [localIgnores, setLocalIgnores] = useState<CharacterIgnoreRecord[]>(() => readCharacterIgnores(workId));
  const [serverIgnores, setServerIgnores] = useState<Map<string, ConsistencyIgnore>>(() => new Map());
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
    setLocalIgnores(readCharacterIgnores(workId));
  }, [workId]);

  // 服务端忽略状态（#3）：端点未开启时 404，静默降级为「仅看 findings.suppressed」。
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const result = await consistencyClient.listIgnores(workId);
        if (!cancelled) setServerIgnores(new Map(result.ignores.map((ignore) => [ignore.fingerprint, ignore])));
      } catch {
        if (!cancelled) setServerIgnores(new Map());
      }
    })();
    return () => { cancelled = true; };
  }, [consistencyClient, workId]);

  const stale = useMemo(
    () => scope === 'chapter' && summary !== null && checkedDoc !== currentDoc,
    [scope, summary, checkedDoc, currentDoc]
  );

  function toggleRule(rule: CharacterConsistencyRule): void {
    setRules((prev) => (prev.includes(rule) ? prev.filter((item) => item !== rule) : [...prev, rule]));
  }

  const runChapterCheck = useCallback(async (): Promise<void> => {
    if (!snapshot || snapshot.chapterId !== chapterId) {
      setError('当前章节正文尚未就绪，请稍后再试');
      return;
    }
    const doc = snapshot.document;
    setLoading(true);
    setError('');
    setProgress(null);
    try {
      // 主路径：服务端一致性中心（显式传四条角色规则，服务端开关放行后执行）
      const response = await consistencyClient.check(workId, { scope: 'chapter', chapter_id: chapterId, rules });
      const mapped = mapServerFindings(response.findings);
      const enriched = enrichFindingsWithDocument(mapped, parseDocument(doc), characters);
      setFindings(enriched);
      setSummary({ ...summaryOf(enriched, response.run.summary.duration_ms, 'server'), run_id: response.run.id });
      setCheckedDoc(doc);
      setScopeTitle('本章');
    } catch (serverError) {
      // 兜底：服务端规则未开启/不可用 → 本地纯函数检查，明确标注来源
      try {
        const local = runCharacterConsistency(parseDocument(doc), characters, chapterId, { rules });
        const reason = serverError instanceof Error ? serverError.message : '服务端检查不可用';
        setFindings(local.findings);
        setSummary({ ...summaryOf(local.findings, local.duration_ms, 'local'), fallback_reason: reason });
        setCheckedDoc(doc);
        setScopeTitle('本章');
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : '角色称呼检查失败');
      }
    } finally {
      setLoading(false);
    }
  }, [snapshot, chapterId, characters, rules, workId, consistencyClient]);

  const runWorkCheck = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError('');
    cancelRef.current = false;
    try {
      // 章标题只用于分组展示，取不到不影响检查
      let chapterTitles: Map<string, string> | undefined;
      try {
        const tree = await loadTree(workId);
        chapterTitles = new Map(tree.chapters.map((chapter) => [chapter.id, chapter.title]));
      } catch {
        chapterTitles = undefined;
      }
      const response = await consistencyClient.check(workId, { scope: 'work', rules });
      const mapped = mapServerFindings(response.findings, chapterTitles ? { chapterTitles } : {});
      setFindings(mapped);
      setSummary({ ...summaryOf(mapped, response.run.summary.duration_ms, 'server'), run_id: response.run.id });
      setCheckedDoc(null);
      setScopeTitle('全书');
    } catch (serverError) {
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
            const next = runCharacterConsistency(parseDocument(detail.document), characters, chapter.id, {
              rules,
              chapterTitle: chapter.title
            });
            chapterFindings.push(...next.findings);
            done += 1;
            setProgress({ done, total: chapters.length });
          }
        });
        await Promise.all(workers);
        chapterFindings.sort((left, right) => {
          if (left.severity !== right.severity) return left.severity === 'P1' ? -1 : 1;
          if (left.chapter_id !== right.chapter_id) return left.chapter_id.localeCompare(right.chapter_id);
          return left.offset - right.offset;
        });
        const reason = serverError instanceof Error ? serverError.message : '服务端检查不可用';
        setFindings(chapterFindings);
        setSummary({ ...summaryOf(chapterFindings, 0, 'local'), fallback_reason: reason });
        setCheckedDoc(null);
        setScopeTitle('全书');
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : '全书检查失败');
      }
    } finally {
      setLoading(false);
      setProgress(null);
    }
  }, [characters, loadChapter, loadTree, rules, workId, consistencyClient]);

  function runCheck(): void {
    if (rules.length === 0) {
      setError('至少选择一条角色称呼规则');
      return;
    }
    if (scope === 'chapter') void runChapterCheck();
    else void runWorkCheck();
  }

  function jump(finding: CharacterFinding): void {
    if (finding.chapter_id && finding.chapter_id !== chapterId) {
      onOpenChapter?.(finding.chapter_id);
      return;
    }
    // 精确跳转（#2）：pid + offset + length；pid/offset 缺失时桥接层退化为章首
    actions?.jumpToParagraphOffset(finding.paragraph_pid, Math.max(0, finding.offset), Math.max(0, finding.length));
  }

  async function prefillReplace(finding: CharacterFinding): Promise<void> {
    if (stale) return;
    if (finding.chapter_id && finding.chapter_id !== chapterId) {
      onOpenChapter?.(finding.chapter_id);
      return;
    }
    let replace = finding.replace;
    if (!replace && finding.paragraph_pid) {
      // 服务端契约不返回 match/replace：按需读一次该章正文补全（不写正文）
      try {
        const detail = await loadChapter(workId, finding.chapter_id || chapterId);
        const [enriched] = enrichFindingsWithDocument([finding], parseDocument(detail.document), characters);
        replace = enriched?.replace;
      } catch {
        replace = undefined;
      }
    }
    if (!replace) {
      setError('该问题缺少正文定位，无法预填替换');
      return;
    }
    actions?.openFind(replace.query, replace.replacement);
  }

  function ignoredReasonOf(finding: CharacterFinding): string | undefined {
    if (finding.source === 'server' && finding.fingerprint) {
      return serverIgnores.get(finding.fingerprint)?.reason;
    }
    const stable = characterIgnoreKey(finding);
    return localIgnores.find((record) => record.key === stable || record.key === finding.id)?.reason;
  }

  function ignoredNow(finding: CharacterFinding): boolean {
    if (finding.source === 'server') {
      if (finding.suppressed) return true;
      return finding.fingerprint ? serverIgnores.has(finding.fingerprint) : false;
    }
    return isIgnored(localIgnores, finding);
  }

  async function ignore(finding: CharacterFinding): Promise<void> {
    const reason = (reasons[finding.id] ?? '').trim();
    if (!reason) {
      setError('忽略前请填写原因');
      return;
    }
    setError('');
    if (finding.source === 'server' && finding.fingerprint) {
      try {
        const result = await consistencyClient.putIgnore(workId, {
          rule_code: finding.rule_code,
          fingerprint: finding.fingerprint,
          reason
        });
        setServerIgnores((prev) => new Map(prev).set(result.ignore.fingerprint, result.ignore));
        setFindings((prev) => prev.map((item) => (item.id === finding.id ? { ...item, suppressed: true } : item)));
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : '忽略失败');
      }
      return;
    }
    const record = addCharacterIgnore(workId, finding, reason);
    if (!record) {
      setError('忽略前请填写原因');
      return;
    }
    setLocalIgnores(readCharacterIgnores(workId));
  }

  async function unignore(finding: CharacterFinding): Promise<void> {
    setError('');
    if (finding.source === 'server' && finding.fingerprint) {
      const fingerprint = finding.fingerprint;
      try {
        await consistencyClient.deleteIgnore(workId, fingerprint);
        setServerIgnores((prev) => {
          const next = new Map(prev);
          next.delete(fingerprint);
          return next;
        });
        setFindings((prev) => prev.map((item) => (item.id === finding.id ? { ...item, suppressed: false } : item)));
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : '解除忽略失败');
      }
      return;
    }
    removeCharacterIgnore(workId, finding);
    setLocalIgnores(readCharacterIgnores(workId));
  }

  const ignoredFindings = useMemo(() => findings.filter((finding) => ignoredNow(finding)), [findings, serverIgnores, localIgnores]);
  const visibleFindings = useMemo(
    () => findings.filter((finding) => !ignoredNow(finding) && !confirmed.has(finding.id)),
    [findings, confirmed, serverIgnores, localIgnores]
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
  const localIgnoreCounts = useMemo(() => ignoreCountByRule(localIgnores), [localIgnores]);
  const source = summary?.source;

  return (
    <section className="character-consistency" aria-label="角色称呼一致性" data-source={source ?? 'idle'}>
      <header className="character-consistency__head">
        <h3>角色称呼</h3>
        <span className="plot-consistency-severity">P1/P2</span>
        {summary ? (
          <span className="character-consistency__severity">{summary.source === 'server' ? '服务端结果' : '本地兜底'}</span>
        ) : null}
      </header>

      {summary?.source === 'local' ? (
        <p className="plot-hint" role="status">
          服务端角色称呼规则未开启或不可用{summary.fallback_reason ? `（${summary.fallback_reason}）` : ''}，已降级为本地检查：结果仅本机，忽略记录仅保存在本机。
        </p>
      ) : summary ? (
        <p className="plot-hint" role="status">
          结果来自服务端一致性中心：四条规则跨端一致，忽略可跨设备与跨 run 生效。
        </p>
      ) : (
        <p className="plot-hint">
          只读检查人名与称呼；不改正文。优先读取服务端一致性中心结果，服务端未开启角色规则时自动降级为本地检查。
        </p>
      )}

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

      {summary ? (
        <div className="plot-consistency-summary" aria-label="角色称呼检查汇总">
          <p>检查完成：{summary.total} 条问题{scopeTitle ? ` · ${scopeTitle}` : ''}</p>
          <ul>
            {CHARACTER_CONSISTENCY_RULES.map((rule) => (
              <li key={rule.code}>{rule.label}：{summary.by_rule[rule.code]}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {summary && visibleFindings.length === 0 && ignoredFindings.length === 0 ? (
        <p className="plot-hint">本次检查没有命中角色称呼问题。</p>
      ) : null}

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
                {finding.match ? (
                  <p className="character-consistency__excerpt">
                    {finding.prefix_ellipsis ? '…' : ''}{finding.before}
                    <mark>{finding.match}</mark>
                    {finding.after}{finding.suffix_ellipsis ? '…' : ''}
                  </p>
                ) : null}
                <p>{finding.message}</p>
                <p className="plot-hint">{finding.suggestion}</p>
                <div className="plot-consistency-actions">
                  <button type="button" onClick={() => jump(finding)}>跳转</button>
                  {finding.replace || (finding.source === 'server' && finding.paragraph_pid) ? (
                    <button type="button" onClick={() => void prefillReplace(finding)} disabled={stale}>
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
                  <button type="button" onClick={() => void ignore(finding)}>忽略</button>
                  <button type="button" onClick={() => setConfirmed((prev) => new Set(prev).add(finding.id))}>标记已确认</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}

      {/* #3：忽略 = 抑制 + 保留计数；列表折叠「已忽略 N 条」，可解除 */}
      {ignoredFindings.length > 0 ? (
        <details className="character-consistency__suppressed">
          <summary>已忽略 {ignoredFindings.length} 条</summary>
          <ul className="character-consistency__findings">
            {ignoredFindings.map((finding) => (
              <li key={finding.id} data-severity={finding.severity}>
                <p className="character-consistency__badges">
                  <span>{CHARACTER_RULE_LABEL[finding.rule_code]}</span>
                  <span>{severityLabel(finding.severity)}</span>
                </p>
                <p>{finding.message}</p>
                {ignoredReasonOf(finding) ? (
                  <p className="plot-hint">忽略原因：{ignoredReasonOf(finding)}</p>
                ) : null}
                <div className="plot-consistency-actions">
                  <button type="button" onClick={() => jump(finding)}>跳转</button>
                  <button type="button" onClick={() => void unignore(finding)}>解除忽略</button>
                </div>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {summary?.source === 'local' && Object.keys(localIgnoreCounts).length > 0 ? (
        <section aria-label="角色称呼忽略统计">
          <h4>本地忽略统计</h4>
          <ul className="plot-consistency-stats">
            {Object.entries(localIgnoreCounts).map(([rule, count]) => (
              <li key={rule}>{CHARACTER_RULE_LABEL[rule as CharacterConsistencyRule] ?? rule}：{count} 次</li>
            ))}
          </ul>
        </section>
      ) : null}
    </section>
  );
}
