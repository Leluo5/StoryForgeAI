import { useState, type JSX } from 'react';
import {
  SUBGRAPH_FACTION_NAME_LIMIT,
  type CharacterBoardResponse,
  type SubgraphPreviewResponse,
  type SubgraphStrategy
} from '@storyforge/contracts';
import {
  characterSubgraphClient,
  type CharacterSubgraphClient
} from './character-subgraph-client';
import { characterErrorMessage } from './character-state';
import './character-subgraph-preview.css';

// M3c-7 · 子图预览面板：按当前作品关系图预览子图，并显式提供「阵营切片」（策略 D）入口。
// 依据：docs/01-产品与设计/子图图谱-卷S2-注入流水线.md §3.0（faction_names 非空即走 D）
//       packages/contracts/src/subgraph.ts §请求 / §meta
// 只读：不发写请求、不改版图；faction_names 为空时与原有策略（A/B/C/E）完全一致。

/** 面板固定任务类型：章节正文创作，缺省预算 600；不选阵营时后端按 E 执行 */
const PREVIEW_TASK_TYPE = 'scene_write' as const;

interface Props {
  workId: string;
  open: boolean;
  /** 当前作品版图角色，阵营选项取自 six_dim.faction */
  characters: CharacterBoardResponse['characters'];
  client?: CharacterSubgraphClient;
  onClose: () => void;
}

/**
 * 阵营候选项：取 six_dim.faction，去空白、去空串、去重，保持版图出现顺序。
 * 单个阵营名 ≤80 由契约兜底（这里不做截断，避免把作者填的名字悄悄改掉）。
 */
export function collectFactionOptions(characters: CharacterBoardResponse['characters']): string[] {
  const seen = new Set<string>();
  for (const character of characters) {
    const faction = character.six_dim.faction?.trim();
    if (faction) seen.add(faction);
  }
  return [...seen];
}

/** 策略文案：D 明确标注「阵营切片」，其余如实展示后端返回的策略码 */
export function strategyLabel(strategy: SubgraphStrategy): string {
  return strategy === 'D' ? '阵营切片（D）' : `策略 ${strategy}`;
}

/** 子图预览：阵营多选（≤3）→ 请求 → 展示策略 / 种子 / 节点边 / no_seed */
export function CharacterSubgraphPreview(props: Props): JSX.Element | null {
  const { workId, open, characters, client = characterSubgraphClient, onClose } = props;
  const [selected, setSelected] = useState<string[]>([]);
  const [result, setResult] = useState<SubgraphPreviewResponse | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const options = collectFactionOptions(characters);
  const atLimit = selected.length >= SUBGRAPH_FACTION_NAME_LIMIT;
  const noSeed = result?.meta.reasons.includes('no_seed') ?? false;

  function toggleFaction(faction: string): void {
    setSelected((current) => {
      if (current.includes(faction)) return current.filter((item) => item !== faction);
      // 最多 3 个：达到上限后不再接受新选项（清空或取消已有选项后可继续选）
      if (current.length >= SUBGRAPH_FACTION_NAME_LIMIT) return current;
      return [...current, faction];
    });
  }

  async function runPreview(): Promise<void> {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      // 选中即传 faction_names；清空后传空数组，回到任务默认策略
      const next = await client.preview(workId, {
        task_type: PREVIEW_TASK_TYPE,
        faction_names: selected
      });
      setResult(next);
    } catch (cause) {
      setResult(null);
      setError(characterErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="character-subgraph-preview"
      role="dialog"
      aria-modal="true"
      aria-label="子图预览"
      aria-busy={busy}
    >
      <div className="character-subgraph-preview__head">
        <h3>子图预览</h3>
        <button type="button" onClick={onClose}>关闭子图预览</button>
      </div>
      <p className="character-subgraph-preview__hint">
        按当前作品的角色关系构建子图。勾选「阵营切片」后，后端以同阵营成员为种子（策略 D）；
        不勾选则沿用任务默认策略，结果与改造前一致。
      </p>

      <fieldset className="character-subgraph-preview__factions">
        <legend>阵营切片（最多 {SUBGRAPH_FACTION_NAME_LIMIT} 个）</legend>
        {options.length === 0 ? (
          <p className="character-subgraph-preview__empty" role="status">
            当前作品还没有填写「阵营」的角色
          </p>
        ) : (
          <ul className="character-subgraph-preview__options">
            {options.map((faction) => {
              const checked = selected.includes(faction);
              return (
                <li key={faction}>
                  <label>
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={!checked && atLimit}
                      onChange={() => toggleFaction(faction)}
                    />
                    {faction}
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        <div className="character-subgraph-preview__selection">
          <span role="status">已选 {selected.length}/{SUBGRAPH_FACTION_NAME_LIMIT}</span>
          <button type="button" disabled={selected.length === 0} onClick={() => setSelected([])}>
            清空选择
          </button>
        </div>
      </fieldset>

      <div className="character-subgraph-preview__actions">
        <button type="button" disabled={busy} onClick={() => void runPreview()}>
          {busy ? '正在生成预览…' : '生成预览'}
        </button>
      </div>

      {error ? <p className="character-subgraph-preview__error" role="alert">{error}</p> : null}

      {result ? (
        <section className="character-subgraph-preview__result" aria-label="子图预览结果">
          <h4>预览结果</h4>
          <dl className="character-subgraph-preview__meta">
            <div>
              <dt>策略</dt>
              <dd data-strategy={result.meta.strategy}>{strategyLabel(result.meta.strategy)}</dd>
            </div>
            <div><dt>种子数</dt><dd>{result.meta.seed_ids.length}</dd></div>
            <div><dt>节点 / 边</dt><dd>{result.meta.node_count} / {result.meta.edge_count}</dd></div>
            <div><dt>预算 / 已用</dt><dd>{result.meta.budget} / {result.meta.used}</dd></div>
          </dl>
          {noSeed ? (
            <p className="character-subgraph-preview__status" role="status" data-reason="no_seed">
              无匹配种子（no_seed）：所选阵营在本作品没有可用角色，本次子图为空，生成会照常继续。
            </p>
          ) : null}
          {result.meta.truncated ? (
            <p className="character-subgraph-preview__status" role="status">已按预算截断</p>
          ) : null}
          {result.meta.degraded ? (
            <p className="character-subgraph-preview__status" role="status">存在降级（部分关系未纳入）</p>
          ) : null}
          {result.nodes.length > 0 ? (
            <ul className="character-subgraph-preview__nodes" aria-label="子图节点">
              {result.nodes.map((node) => (
                <li key={node.character_id}>
                  {node.profile_missing ? `${node.name}（未建档）` : node.name}
                  {node.is_seed ? '（种子）' : ''}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
    </section>
  );
}
