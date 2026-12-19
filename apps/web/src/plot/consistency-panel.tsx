import { useCallback, useEffect, useState, type JSX } from 'react';
import type {
  ConsistencyFinding,
  ConsistencyIgnoreStat,
  ConsistencyRuleCode,
  ConsistencyRun
} from '@storyforge/contracts';
import {
  CONSISTENCY_DEFAULT_RULE_CODES,
  CONSISTENCY_RULE_LABEL,
  CONSISTENCY_RULE_SEVERITY
} from '@storyforge/contracts';
import { consistencyClient, type ConsistencyClient } from './consistency-client';
import { readFeatureFlag } from '../editor/feature-flags';
import { CharacterConsistencySection } from './character-consistency-section';
import { characterClient as defaultCharacterClient } from '../character/character-client';
import { getChapter as defaultGetChapter, getTree as defaultGetTree } from '../works/writing-client';

// W25a F3 §2.10 一致性检查共用页面（设计 §4）。
// 工作台「体检」与剧情面板两处入口都打开这个页面：同一次检查、同一份结果。
// 按规则分批灰度：勾选规则后只执行选中的规则；忽略需填写原因，计数按作品保留。

interface Props {
  workId: string;
  client?: ConsistencyClient;
  /** 首版灰度：默认只跑勾选的规则（缺省六条全跑） */
  defaultRules?: ConsistencyRuleCode[];
  /**
   * W22：章节右键「一致性检查（本章）」按章检查（scope=chapter），
   * 缺省按全书检查；两种情况共用本页面与 W25a 端点（口径 5）。
   */
  chapterId?: string | undefined;
  /** W2 5c：角色称呼规则始终针对当前活动章，即使 W25a 仍按全书运行 */
  characterChapterId?: string | undefined;
  onOpenChapter?: ((chapterId: string) => void) | undefined;
  onFocusNode?: ((nodeId: string) => void) | undefined;
  /** W2 5c：角色称呼规则组（测试可注入角色客户端） */
  characterClient?: Pick<typeof defaultCharacterClient, 'listCharacters'> | undefined;
  onOpenCharacter?: ((characterId: string) => void) | undefined;
  /** W2 5c：全书检查时按章读取正文（测试可注入） */
  loadTree?: typeof defaultGetTree | undefined;
  loadChapter?: typeof defaultGetChapter | undefined;
}

export function ConsistencyPanel({
  workId,
  client = consistencyClient,
  defaultRules,
  chapterId,
  characterChapterId,
  onOpenChapter,
  onFocusNode,
  characterClient = defaultCharacterClient,
  onOpenCharacter,
  loadTree,
  loadChapter
}: Props): JSX.Element {
  const chapterConsistencyEnabled = readFeatureFlag('editor.consistencyChapter');
  const [rules, setRules] = useState<ConsistencyRuleCode[]>(defaultRules ?? [...CONSISTENCY_DEFAULT_RULE_CODES]);
  const [run, setRun] = useState<ConsistencyRun | null>(null);
  const [findings, setFindings] = useState<ConsistencyFinding[]>([]);
  const [runs, setRuns] = useState<ConsistencyRun[]>([]);
  const [stats, setStats] = useState<ConsistencyIgnoreStat[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const loadHistory = useCallback(async () => {
    try {
      const [runsResult, statsResult] = await Promise.all([
        client.listRuns(workId, 20),
        client.ignoreStats(workId)
      ]);
      setRuns(runsResult.runs);
      setStats(statsResult.stats);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '检查历史加载失败');
    }
  }, [client, workId]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  function toggleRule(rule: ConsistencyRuleCode): void {
    setRules((prev) => (prev.includes(rule) ? prev.filter((item) => item !== rule) : [...prev, rule]));
  }

  async function runCheck(): Promise<void> {
    if (rules.length === 0) {
      setError('至少选择一条规则');
      return;
    }
    setLoading(true);
    setError('');
    try {
      // W22：章节粒度按章检查（耗时「中」），否则全书检查（跨章「长」）
      const result = await client.check(
        workId,
        chapterId ? { scope: 'chapter', chapter_id: chapterId, rules } : { scope: 'work', rules }
      );
      setRun(result.run);
      setFindings(result.findings);
      await loadHistory();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '一致性检查失败');
    } finally {
      setLoading(false);
    }
  }

  async function openRun(runId: string): Promise<void> {
    setLoading(true);
    setError('');
    try {
      const [findingsResult, runsResult] = await Promise.all([
        client.listFindings(workId, runId),
        client.listRuns(workId, 20)
      ]);
      setFindings(findingsResult.findings);
      setRun(runsResult.runs.find((item) => item.id === runId) ?? null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '检查结果加载失败');
    } finally {
      setLoading(false);
    }
  }

  async function patchFinding(finding: ConsistencyFinding, status: 'ignored' | 'fixed'): Promise<void> {
    const reason = (reasons[finding.id] ?? '').trim();
    if (status === 'ignored' && !reason) {
      setError('忽略前请填写原因');
      return;
    }
    setError('');
    try {
      const result = await client.patchFinding(workId, finding.id, {
        status,
        ...(status === 'ignored' ? { ignore_reason: reason } : {})
      });
      setFindings((prev) => prev.map((item) => (item.id === finding.id ? result.finding : item)));
      const statsResult = await client.ignoreStats(workId);
      setStats(statsResult.stats);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '更新失败');
    }
  }

  function jump(finding: ConsistencyFinding): void {
    if (finding.jump.tab === 'plot' && finding.jump.node_id && onFocusNode) {
      onFocusNode(finding.jump.node_id);
      return;
    }
    const chapterId = finding.chapter_id ?? finding.jump.chapter_id;
    if (chapterId && onOpenChapter) onOpenChapter(chapterId);
  }

  const grouped = CONSISTENCY_DEFAULT_RULE_CODES.map((rule) => ({
    rule,
    items: findings.filter((finding) => finding.rule_code === rule)
  })).filter((group) => group.items.length > 0);

  return (
    <section className="plot-consistency-panel" aria-label="一致性检查">
      <header className="plot-panel-header">
        <h2>{chapterConsistencyEnabled && chapterId ? '一致性检查 · 本章' : '一致性检查'}</h2>
        <button type="button" onClick={() => void runCheck()} disabled={loading}>
          {loading ? '检查中…' : '开始检查'}
        </button>
      </header>
      <p className="plot-hint">
        只读检查，不改正文与关系；同一批规则重复检查结果稳定。
        {chapterId ? '本章检查（预计耗时：中）' : '全书检查（预计耗时：长）'}
      </p>

      <fieldset className="plot-consistency-rules" aria-label="检查规则">
        <legend>规则（分批灰度）</legend>
        {CONSISTENCY_DEFAULT_RULE_CODES.map((rule) => (
          <label key={rule}>
            <input type="checkbox" checked={rules.includes(rule)} onChange={() => toggleRule(rule)} />
            {CONSISTENCY_RULE_LABEL[rule]}
          </label>
        ))}
      </fieldset>

      {error ? <p className="plot-error" role="alert">{error}</p> : null}

      {run ? (
        <div className="plot-consistency-summary" aria-label="检查汇总">
          <p>
            检查完成：{run.summary.total} 条问题 · 用时 {run.summary.duration_ms}ms
          </p>
          <ul>
            {(Object.entries(run.summary.by_rule) as Array<[string, number]>).map(([rule, count]) => (
              <li key={rule}>
                {CONSISTENCY_RULE_LABEL[rule as ConsistencyRuleCode] ?? rule}：{count}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {findings.length === 0 && run ? <p className="plot-hint">本次检查没有命中问题。</p> : null}

      {grouped.map((group) => (
        <section key={group.rule} aria-label={CONSISTENCY_RULE_LABEL[group.rule]}>
          <h3>
            {CONSISTENCY_RULE_LABEL[group.rule]}（{group.items.length}）
            <span className="plot-consistency-severity">{CONSISTENCY_RULE_SEVERITY[group.rule]}</span>
          </h3>
          <ul className="plot-consistency-findings">
            {group.items.map((finding) => (
              <li key={finding.id} data-status={finding.status}>
                <p>{finding.message}</p>
                <p className="plot-hint">{finding.suggestion}</p>
                {finding.ignore_count > 0 ? (
                  <p className="plot-hint">已忽略 {finding.ignore_count} 次</p>
                ) : null}
                <div className="plot-consistency-actions">
                  <button type="button" onClick={() => jump(finding)}>
                    跳转
                  </button>
                  {finding.status === 'open' ? (
                    <>
                      <input
                        aria-label={`忽略原因 ${finding.message}`}
                        placeholder="忽略原因"
                        value={reasons[finding.id] ?? ''}
                        maxLength={200}
                        onChange={(event) =>
                          setReasons((prev) => ({ ...prev, [finding.id]: event.target.value }))
                        }
                      />
                      <button type="button" onClick={() => void patchFinding(finding, 'ignored')}>
                        忽略
                      </button>
                      <button type="button" onClick={() => void patchFinding(finding, 'fixed')}>
                        标记已修复
                      </button>
                    </>
                  ) : (
                    <span className="plot-consistency-status">
                      {finding.status === 'ignored' ? '已忽略' : '已修复'}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}

      {/* W2 5c：同一页面内的角色称呼规则组；开关关闭时不渲染，既有六条规则不受影响 */}
      {chapterConsistencyEnabled && (characterChapterId ?? chapterId) ? (
        <CharacterConsistencySection
          workId={workId}
          chapterId={(characterChapterId ?? chapterId)!}
          characterClient={characterClient}
          consistencyClient={client}
          onOpenChapter={onOpenChapter}
          onOpenCharacter={onOpenCharacter}
          {...(loadTree ? { loadTree } : {})}
          {...(loadChapter ? { loadChapter } : {})}
        />
      ) : null}

      {runs.length > 0 ? (
        <section aria-label="检查历史">
          <h3>检查历史</h3>
          <ul className="plot-consistency-runs">
            {runs.map((item) => (
              <li key={item.id}>
                <button type="button" onClick={() => void openRun(item.id)}>
                  {new Date(item.created_at).toLocaleString('zh-CN')} · {item.summary.total} 条 ·{' '}
                  {item.status}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {stats.length > 0 ? (
        <section aria-label="忽略统计">
          <h3>忽略统计（按作品保留）</h3>
          <ul className="plot-consistency-stats">
            {stats.slice(0, 10).map((stat) => (
              <li key={`${stat.rule_code}-${stat.fingerprint}`}>
                {CONSISTENCY_RULE_LABEL[stat.rule_code]}：{stat.ignore_count} 次
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </section>
  );
}
