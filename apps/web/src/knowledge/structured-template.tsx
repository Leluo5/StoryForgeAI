// ============================================================================
// M3c-3 知识库 · 11 类结构化渲染模板（R12）
// 依据：docs/04-功能交付档案/M3c-3-知识库/06-设计更新-11类扩展与判定重构.md §3.3 / §3.4 / §6.4
//
// 职责：按 entry_type 渲染结构化内容；统一走「只读宽类型 + 防御式取值」。
//   - 详情响应体的 structured 为只读宽类型（knowledgeStructuredResponseSchema），
//     既有 11 类新结构，也容纳存量旧结构（旧字段 sections/method/plot_summary/completion 等）。
//   - 取值一律经 asString/asStrings/asRecords 归一化；缺失字段跳过，旧结构走降级占位，不抛错。
//   - 类型签名常量与后端 knowledgeStructuredSchema 逐类必填字段一一对应。
// 复用方：entry-detail.tsx、knowledge-manager.tsx（详情双入口共用同一渲染器）。
// ============================================================================

import type { JSX, ReactNode } from 'react';
import type { KnowledgeEntryDetail, KnowledgeEntryType } from '@storyforge/contracts';
import { NovelCharacterPromoteList, toNovelCharacterRows } from './novel-character-promote';

/** 小说角色块的可选提升入口配置（仅知识库详情传入；entry-detail 等只读场景不传） */
export interface NovelPromoteConfig {
  novelId: string;
  /** 提交成功后由调用方刷新条目/角色状态并提示 */
  onPromoted: (message: string) => void;
}

export type StructuredRecord = Record<string, unknown>;

function asStructured(value: KnowledgeEntryDetail['structured']): StructuredRecord | null {
  if (value === null) return null;
  if (typeof value === 'object') return value as unknown as StructuredRecord;
  return null;
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function asStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

export function asRecords(value: unknown): StructuredRecord[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is StructuredRecord => item !== null && typeof item === 'object'
  );
}

/**
 * 各类型的结构签名（06-设计更新 §3.3 各类必填字段）。
 * 签名字段缺失即判定为「存量旧结构」→ 整体走降级占位，不报错。
 */
export const STRUCTURED_SIGNATURE: Record<KnowledgeEntryType, string> = {
  article: 'summary',
  setting: 'summary',
  paper: 'research_question',
  novel: 'world_setting',
  inspiration: 'raw_text',
  character: 'name',
  plot_template: 'structure_name',
  reference_work: 'work_title',
  technique: 'technique_name',
  reader_feedback: 'source',
  timeline: 'title'
};

// ───────────────────────── 通用渲染块 ─────────────────────────

function Block({ title, children }: { title: string; children: ReactNode }): JSX.Element {
  return (
    <section className="structured-block">
      <h4 className="structured-block__title">{title}</h4>
      <div className="structured-block__body">{children}</div>
    </section>
  );
}

/** 键值字段块：值为空时不渲染 */
function FieldBlocks({ fields }: { fields: Array<[string, string | undefined]> }): JSX.Element {
  return (
    <>
      {fields.map(([label, value]) =>
        value ? (
          <Block key={label} title={label}>
            <p>{value}</p>
          </Block>
        ) : null
      )}
    </>
  );
}

/** 要点列表块：为空时不渲染 */
function BulletBlocks({ title, items }: { title: string; items: string[] }): JSX.Element | null {
  if (items.length === 0) return null;
  return (
    <Block title={title}>
      <ul>
        {items.map((item, i) => <li key={i}>{item}</li>)}
      </ul>
    </Block>
  );
}

// ───────────────────────── 旧结构降级占位（§3.4） ─────────────────────────

/**
 * 存量旧结构降级展示：按字段类型尽力渲染（字符串→键值块、字符串数组→列表块），
 * 未知形状（对象/数组嵌套）跳过，不抛错、不占位报错。
 */
export function LegacyStructuredBlocks({ s }: { s: StructuredRecord }): JSX.Element {
  const entries = Object.entries(s).filter(
    ([key, value]) =>
      key !== 'entry_type' && key !== 'paragraphs' && value !== null && value !== undefined
  );
  if (entries.length === 0) {
    return <p className="knowledge-empty" role="status">结构化内容为空。</p>;
  }
  return (
    <Block title="结构化内容（旧版结构，仅降级展示）">
      {entries.map(([key, value]) => {
        if (Array.isArray(value)) {
          const items = asStrings(value);
          if (items.length === 0) return null;
          return (
            <ul key={key}>
              {items.map((item, i) => <li key={i}>{item}</li>)}
            </ul>
          );
        }
        if (typeof value === 'string') {
          return (
            <p key={key}>
              <strong>{key}</strong>：{value}
            </p>
          );
        }
        return null;
      })}
    </Block>
  );
}

// ───────────────────────── 11 类渲染模板 ─────────────────────────

/**
 * 11 类结构化渲染：核心 5 类 + 扩展 6 类（P0 character/plot_template、P1 reference_work/technique、
 * P2 reader_feedback/timeline）。entryType 与结构化数据解耦传入，便于存量旧结构降级。
 */
export function StructuredTemplate({ entryType, structured, novelPromote }: {
  entryType: KnowledgeEntryType;
  structured: KnowledgeEntryDetail['structured'];
  /** RA-4 T05：小说角色块的「提升为档案」入口（不传时保持只读渲染） */
  novelPromote?: NovelPromoteConfig;
}): JSX.Element {
  const s = asStructured(structured);
  if (!s) {
    return <p className="knowledge-empty" role="status">暂无结构化结果。</p>;
  }
  if (!asString(s[STRUCTURED_SIGNATURE[entryType]])) {
    // 存量/缺签名的 novel 仍走降级渲染，但角色快照可读时保留提升入口
    const snapshotRows = entryType === 'novel' ? toNovelCharacterRows(s.characters) : [];
    return (
      <>
        {novelPromote && snapshotRows.length > 0 ? (
          <Block title={`角色（${snapshotRows.length}）`}>
            <NovelCharacterPromoteList
              novelId={novelPromote.novelId}
              characters={snapshotRows}
              onPromoted={novelPromote.onPromoted}
            />
          </Block>
        ) : null}
        <LegacyStructuredBlocks s={s} />
      </>
    );
  }

  switch (entryType) {
    case 'article':
    case 'setting': {
      const items = asRecords(s.setting_items).map((it) => ({
        name: asString(it.name) ?? '（未命名）',
        content: asString(it.content) ?? '',
        category: asString(it.category)
      }));
      return (
        <>
          <FieldBlocks fields={[['摘要', asString(s.summary)]]} />
          {items.length > 0 && (
            <Block title={`设定项（${items.length}）`}>
              {items.map((item, i) => (
                <div key={i} style={{ marginBottom: 8 }}>
                  <p>
                    <strong>{item.name}</strong>
                    {item.category ? ` · ${item.category}` : ''}
                  </p>
                  {item.content && <p>{item.content}</p>}
                </div>
              ))}
            </Block>
          )}
          <BulletBlocks title="核心观点" items={asStrings(s.key_points)} />
          <BulletBlocks title="标签清单" items={asStrings(s.tag_list)} />
        </>
      );
    }
    case 'paper':
      return (
        <FieldBlocks
          fields={[
            ['研究问题', asString(s.research_question)],
            ['研究方法', asString(s.research_method)],
            ['核心结论', asString(s.core_conclusion)],
            ['局限', asString(s.limitation)],
            ['设计启发', asString(s.design_insight)]
          ]}
        />
      );
    case 'novel': {
      const characters = toNovelCharacterRows(s.characters);
      const plotLines = asRecords(s.plot_lines).map((p) => ({
        type: asString(p.type),
        summary: asString(p.summary) ?? ''
      }));
      return (
        <>
          {characters.length > 0 && (
            <Block title={`角色（${characters.length}）`}>
              {novelPromote ? (
                <NovelCharacterPromoteList
                  novelId={novelPromote.novelId}
                  characters={characters}
                  onPromoted={novelPromote.onPromoted}
                />
              ) : (
                characters.map((c, i) => (
                  <div key={i} style={{ marginBottom: 8 }}>
                    <p><strong>{c.name}</strong></p>
                    {c.description && <p>{c.description}</p>}
                    {c.relationships.length > 0 && <p>关系：{c.relationships.join('、')}</p>}
                  </div>
                ))
              )}
            </Block>
          )}
          {plotLines.length > 0 && (
            <Block title={`情节脉络（${plotLines.length}）`}>
              {plotLines.map((line, i) => (
                <div key={i} style={{ marginBottom: 8 }}>
                  <p><strong>{line.type ? `${line.type}线` : `线 ${i + 1}`}</strong></p>
                  {line.summary && <p>{line.summary}</p>}
                </div>
              ))}
            </Block>
          )}
          <BulletBlocks title="叙事风格" items={asStrings(s.narrative_style)} />
          <FieldBlocks fields={[['世界设定', asString(s.world_setting)]]} />
        </>
      );
    }
    case 'inspiration':
      return (
        <>
          <FieldBlocks
            fields={[['碎片原文', asString(s.raw_text)], ['补全文', asString(s.enriched_text)]]}
          />
          <p className="knowledge-empty">关联条目 {asStrings(s.related_ids).length} 条</p>
        </>
      );
    case 'character': {
      const relationships = asRecords(s.relationships).map((r) => ({
        target: asString(r.target) ?? '',
        relation: asString(r.relation) ?? ''
      }));
      return (
        <>
          <FieldBlocks
            fields={[
              ['身份', asString(s.identity)],
              ['人物背景', asString(s.background)],
              ['语言风格', asString(s.speech_style)],
              ['人物弧光', asString(s.arc)],
              ['外形', asString(s.appearance)],
              ['备注', asString(s.notes)]
            ]}
          />
          <BulletBlocks title="性格关键词" items={asStrings(s.personality)} />
          {relationships.length > 0 && (
            <Block title={`人物关系（${relationships.length}）`}>
              <ul>
                {relationships.map((r, i) => (
                  <li key={i}>
                    {r.target}
                    {r.relation ? ` · ${r.relation}` : ''}
                  </li>
                ))}
              </ul>
            </Block>
          )}
          <BulletBlocks title="别名" items={asStrings(s.aliases)} />
          <BulletBlocks title="关键台词" items={asStrings(s.key_quotes)} />
        </>
      );
    }
    case 'plot_template': {
      const beats = asRecords(s.beats).map((b) => ({
        order: typeof b.order === 'number' ? b.order : 0,
        name: asString(b.name) ?? '',
        description: asString(b.description) ?? '',
        purpose: asString(b.purpose)
      }));
      return (
        <>
          <FieldBlocks
            fields={[
              ['结构名称', asString(s.structure_name)],
              ['结构说明', asString(s.description)],
              ['冲突模式', asString(s.conflict_pattern)],
              ['用法示例', asString(s.example_usage)]
            ]}
          />
          {beats.length > 0 && (
            <Block title={`情节点（${beats.length}）`}>
              {beats.map((beat, i) => (
                <div key={i} style={{ marginBottom: 8 }}>
                  <p>
                    <strong>{beat.order > 0 ? `#${beat.order} ` : ''}{beat.name}</strong>
                    {beat.purpose ? ` · ${beat.purpose}` : ''}
                  </p>
                  {beat.description && <p>{beat.description}</p>}
                </div>
              ))}
            </Block>
          )}
          <BulletBlocks title="适用题材" items={asStrings(s.applicable_genres)} />
        </>
      );
    }
    case 'reference_work':
      return (
        <>
          <FieldBlocks
            fields={[
              ['作品名', asString(s.work_title)],
              ['目标读者', asString(s.target_audience)],
              ['备注', asString(s.notes)]
            ]}
          />
          <BulletBlocks title="类型" items={asStrings(s.genre)} />
          <BulletBlocks title="优点" items={asStrings(s.strengths)} />
          <BulletBlocks title="不足" items={asStrings(s.weaknesses)} />
          <BulletBlocks title="关键手法" items={asStrings(s.key_techniques)} />
          <BulletBlocks title="可借鉴点" items={asStrings(s.takeaways)} />
        </>
      );
    case 'technique':
      return (
        <>
          <FieldBlocks
            fields={[['技法名', asString(s.technique_name)], ['技法说明', asString(s.description)]]}
          />
          <BulletBlocks title="操作步骤" items={asStrings(s.steps)} />
          <BulletBlocks title="示例" items={asStrings(s.examples)} />
          <BulletBlocks title="常见误区" items={asStrings(s.common_mistakes)} />
          <BulletBlocks title="适用场景" items={asStrings(s.applicable_scenes)} />
        </>
      );
    case 'reader_feedback':
      return (
        <>
          <FieldBlocks fields={[['来源', asString(s.source)]]} />
          <BulletBlocks title="正向反馈" items={asStrings(s.positive_points)} />
          <BulletBlocks title="负向反馈" items={asStrings(s.negative_points)} />
          <BulletBlocks title="行动建议" items={asStrings(s.action_suggestions)} />
          <BulletBlocks title="数据洞察" items={asStrings(s.data_insights)} />
        </>
      );
    case 'timeline': {
      const events = asRecords(s.events).map((e) => ({
        marker: asString(e.date_or_order) ?? '',
        event: asString(e.event) ?? '',
        importance: asString(e.importance)
      }));
      return (
        <>
          <FieldBlocks fields={[['时间线标题', asString(s.title)], ['范围', asString(s.scope)]]} />
          {events.length > 0 && (
            <Block title={`事件（${events.length}）`}>
              <ul>
                {events.map((e, i) => (
                  <li key={i}>
                    {e.marker && <strong>{e.marker}</strong>}
                    {e.event ? ` ${e.event}` : ''}
                    {e.importance ? <small> · {e.importance}</small> : null}
                  </li>
                ))}
              </ul>
            </Block>
          )}
        </>
      );
    }
    default:
      return <p className="knowledge-empty" role="status">暂无结构化模板。</p>;
  }
}